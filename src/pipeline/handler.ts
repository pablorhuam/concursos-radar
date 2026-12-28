import { createHash } from "node:crypto";
import { z } from "zod";
import { HEADLESS_FONTE, ingestHeadlessOutput, parseClassifyOutput } from "../collectors/headless.js";
import type { Collector } from "../collectors/types.js";
import { applyExtraction, documentKey, markFailedAttempt, validateExtraction } from "../core/extraction.js";
import { applySearch, MAX_SEARCH_ATTEMPTS, sourceUrlsOf, validateSearch } from "../core/search-fields.js";
import { normalizeText } from "../core/normalize.js";
import { mergeEditais, primaryKey, secondaryKey } from "../core/dedupe.js";
import { isRecent } from "../core/recency.js";
import { buildMeta, decidePublish, type PublishDecision, type SourceResult } from "../core/publish.js";
import { editalSchema, metaSchema } from "../core/schema.js";
import type { Edital, Meta, SourceStatus } from "../core/types.js";
import type { DispatchResult } from "./dispatch.js";
import type { ItemStore, ObjectStore, PutOptions, RunLock } from "./ports.js";
import { defaultSleep, withRetry } from "./retry.js";

export const EDITAIS_KEY = "editais.json";
export const META_KEY = "meta.json";
export const INBOX_PREFIX = "inbox/";
export const VERSIONS_PREFIX = "versions/";
/** One file per edital document written by the headless extraction job: inbox/extractions/<key>.json. */
export const EXTRACTIONS_PREFIX = "inbox/extractions/";
/** Text the extraction read, kept so the ingest can check each quote against it: inbox/edital-text/<key>.txt. */
export const EDITAL_TEXT_PREFIX = "inbox/edital-text/";
/** One file per edital written by the headless search job: inbox/searches/<key>.json (same key as the extractions). */
export const SEARCHES_PREFIX = "inbox/searches/";
/** Text of the source pages the search named, so each quote can be checked: inbox/search-text/<documentKey(fonteUrl)>.txt. */
export const SEARCH_TEXT_PREFIX = "inbox/search-text/";
export const MAX_SEARCH_FILES = 20;
export const MAX_SEARCH_BYTES = 256 * 1024;
export const MAX_SEARCH_TEXT_BYTES = 400 * 1024;
export const MAX_EXTRACTION_FILES = 50;
export const MAX_EXTRACTION_BYTES = 256 * 1024;
export const MAX_EDITAL_TEXT_BYTES = 400 * 1024;

const JSON_PUT: PutOptions = {
  contentType: "application/json; charset=utf-8",
  cacheControl: "public, max-age=60",
};

export type PipelineEvent = { mode: "collect" } | { mode: "ingest"; headlessError?: string };

export interface PipelineDeps {
  objects: ObjectStore;
  items: ItemStore;
  /** Guards against overlapping runs. Absent means no lock (unit tests, local use). */
  lock?: RunLock;
  /** Identifies this run in the lock item. */
  runId?: string;
  collectors: Collector[];
  /** Called in collect mode after the deterministic run; absent means headless is not configured. */
  dispatch?: () => Promise<DispatchResult>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  retryAttempts?: number;
  retryBaseMs?: number;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

export interface PipelineSummary {
  mode: PipelineEvent["mode"];
  published: boolean;
  reason: PublishDecision["reason"] | "locked";
  total: number;
  sources: Record<string, SourceStatus>;
  conflicts: number;
}

/** Name the sample seed (scripts/build-sample-data.ts) uses in meta.sources. */
const SAMPLE_SOURCE = "amostra";
const servedSchema = z.object({ editais: z.array(editalSchema) });

/**
 * Read the served editais.json. Tolerates the legacy bare-array shape and drops invalid items,
 * so old or hand-edited data never blocks a run.
 */
export function parseServed(bytes: Uint8Array | null): Edital[] {
  if (!bytes) return [];
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return [];
  }
  const list = Array.isArray(json) ? json : (json as { editais?: unknown } | null)?.editais;
  if (!Array.isArray(list)) return [];
  const out: Edital[] = [];
  for (const item of list) {
    const r = editalSchema.safeParse(item);
    if (r.success) out.push(r.data);
  }
  return out;
}

function parseMeta(bytes: Uint8Array | null): Meta | null {
  if (!bytes) return null;
  try {
    const r = metaSchema.safeParse(JSON.parse(Buffer.from(bytes).toString("utf8")));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

function contentHash(e: Edital): string {
  const { coletadoEm: _ignored, ...rest } = e;
  void _ignored;
  return createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

const errMessage = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 300);

const enc = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));

/** Encode and re-validate the whole set before any byte is written. Throws on an invalid set. */
function encodeServed(editais: Edital[]): Uint8Array {
  const doc = { editais };
  servedSchema.parse(doc);
  return enc(doc);
}

/**
 * Atomic publish: write immutable versioned copies first, then switch the live keys with
 * server-side copies (editais.json before meta.json). A failure before the first copy leaves
 * the live keys untouched.
 */
async function publishAtomic(objects: ObjectStore, editais: Edital[], meta: Meta, now: Date): Promise<void> {
  const editaisBody = encodeServed(editais);
  const metaBody = enc(metaSchema.parse(meta));
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const vEditais = `${VERSIONS_PREFIX}${stamp}/${EDITAIS_KEY}`;
  const vMeta = `${VERSIONS_PREFIX}${stamp}/${META_KEY}`;
  await objects.put(vEditais, editaisBody, JSON_PUT);
  await objects.put(vMeta, metaBody, JSON_PUT);
  await objects.copy(vEditais, EDITAIS_KEY, JSON_PUT);
  await objects.copy(vMeta, META_KEY, JSON_PUT);
}

interface InboxOutcome {
  results: SourceResult[];
  incoming: Edital[];
  classifyFiles: { key: string; raw: string }[];
  /** Keys safe to delete once the run is published (valid) or immediately (malformed). */
  validKeys: string[];
  invalidKeys: string[];
  status: SourceStatus;
}

async function readInbox(objects: ObjectStore, now: Date, headlessError: string | undefined): Promise<InboxOutcome> {
  const out: InboxOutcome = {
    results: [],
    incoming: [],
    classifyFiles: [],
    validKeys: [],
    invalidKeys: [],
    status: { status: "ignorado", count: 0, erro: "sem candidatos no inbox" },
  };
  if (headlessError) {
    out.results.push({ fonte: HEADLESS_FONTE, ok: false, editais: [], erro: headlessError });
    out.status = { status: "erro", count: 0, erro: headlessError.slice(0, 300) };
    return out;
  }
  // Filter by kind before limiting, so extraction and text files can never crowd out the candidate files.
  const all = (await objects.list(INBOX_PREFIX)).sort();
  const editaisKeys = all.filter((k) => k.startsWith(`${INBOX_PREFIX}editais-`)).slice(0, 20);
  const keys = [...all.filter((k) => k.startsWith(`${INBOX_PREFIX}classify-`)).slice(0, 20), ...editaisKeys];
  const errors: string[] = [];
  let anyOk = false;
  let rejected = 0;
  for (const key of keys.filter((k) => k.startsWith(`${INBOX_PREFIX}classify-`))) {
    const body = await objects.get(key);
    if (body) out.classifyFiles.push({ key, raw: Buffer.from(body).toString("utf8") });
  }
  for (const key of editaisKeys) {
    const body = await objects.get(key);
    const ing = ingestHeadlessOutput(body ? Buffer.from(body).toString("utf8") : "", now);
    rejected += ing.rejected;
    if (ing.ok && (ing.editais.length > 0 || ing.rejected === 0)) {
      anyOk = true;
      out.incoming.push(...ing.editais);
      out.validKeys.push(key);
    } else {
      errors.push(ing.ok ? "todos os itens foram rejeitados pela validacao" : (ing.error ?? "invalido"));
      out.invalidKeys.push(key);
    }
  }
  if (editaisKeys.length === 0) return out;
  if (anyOk) {
    out.results.push({ fonte: HEADLESS_FONTE, ok: true, editais: out.incoming });
    out.status = {
      status: "ok",
      count: out.incoming.length,
      ...(rejected > 0 ? { erro: `${rejected} itens rejeitados pela validacao` } : {}),
    };
  } else {
    const erro = `saida do headless invalida: ${errors[0] ?? "desconhecido"}`;
    out.results.push({ fonte: HEADLESS_FONTE, ok: false, editais: [], erro });
    out.status = { status: "erro", count: 0, erro: erro.slice(0, 300) };
  }
  return out;
}

/** Apply headless classify results to cargos still in "outras". Unknown ids were mapped to "outras" by the parser. */
function applyClassification(editais: Edital[], files: { raw: string }[]): Edital[] {
  const names = [...new Set(editais.flatMap((e) => e.cargos.filter((c) => c.carreiraId === "outras").map((c) => c.nome)))];
  if (names.length === 0 || files.length === 0) return editais;
  const map = new Map<string, Edital["carreiras"][number]>();
  for (const f of files) {
    const parsed = parseClassifyOutput(f.raw, names);
    if (parsed) for (const [k, v] of parsed) map.set(k, v);
  }
  if (map.size === 0) return editais;
  return editais.map((e) => {
    let changed = false;
    const cargos = e.cargos.map((c) => {
      const id = c.carreiraId === "outras" ? map.get(normalizeText(c.nome)) : undefined;
      if (!id || id === "outras") return c;
      changed = true;
      return { ...c, carreiraId: id };
    });
    if (!changed || e.classificadoPor === "manual") return e;
    return { ...e, cargos, carreiras: [...new Set(cargos.map((c) => c.carreiraId))], classificadoPor: "headless" as const };
  });
}

const extractionWrapper = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  modelo: z.string().regex(/^[A-Za-z0-9._-]{1,60}$/).optional(),
  /** Short code written by the scripts when a document could not be read or the model never answered with JSON. */
  falha: z.string().max(60).optional(),
  dados: z.unknown().optional(),
});

interface ExtractionOutcome {
  editais: Edital[];
  applied: number;
  failed: number;
  /** Extraction and text keys safe to delete once the run is published. */
  validKeys: string[];
  /** Unusable files: deleted right away. */
  invalidKeys: string[];
}

/**
 * Apply the extraction files to the editais they reference. Everything in the files is untrusted: each one is
 * size-limited, parsed, matched to an edital by document key, and validated field by field against the text the
 * model read. A bad file only marks that one edital (partial or not extracted); it never rejects the publication.
 */
async function applyExtractions(objects: ObjectStore, editais: Edital[], now: Date, log: (m: string, f?: Record<string, unknown>) => void): Promise<ExtractionOutcome> {
  const out: ExtractionOutcome = { editais, applied: 0, failed: 0, validKeys: [], invalidKeys: [] };
  const keys = (await objects.list(EXTRACTIONS_PREFIX))
    .filter((k) => /^inbox\/extractions\/[a-f0-9]{32}\.json$/.test(k))
    .sort()
    .slice(0, MAX_EXTRACTION_FILES);
  if (keys.length === 0) return out;
  const byDoc = new Map<string, number>();
  editais.forEach((e, i) => byDoc.set(documentKey(e.urlOriginal), i));
  const next = [...editais];
  for (const key of keys) {
    const body = await objects.get(key);
    const parsed = (() => {
      if (!body || body.byteLength > MAX_EXTRACTION_BYTES) return null;
      try {
        const w = extractionWrapper.safeParse(JSON.parse(Buffer.from(body).toString("utf8")));
        return w.success ? w.data : null;
      } catch {
        return null;
      }
    })();
    const idx = parsed ? byDoc.get(parsed.id) : undefined;
    if (!parsed || idx === undefined) {
      out.invalidKeys.push(key);
      out.failed += 1;
      continue;
    }
    const textKey = `${EDITAL_TEXT_PREFIX}${parsed.id}.txt`;
    const edital = next[idx] as Edital;
    if (parsed.falha !== undefined || parsed.dados === undefined) {
      next[idx] = markFailedAttempt(edital, now, parsed.falha ?? "saida_invalida");
      out.failed += 1;
    } else {
      const textBytes = await objects.get(textKey);
      const sourceText = textBytes && textBytes.byteLength <= MAX_EDITAL_TEXT_BYTES ? Buffer.from(textBytes).toString("utf8") : undefined;
      const result = validateExtraction(parsed.dados, { now, publicadoEm: edital.publicadoEm, ...(sourceText !== undefined ? { sourceText } : {}) });
      if (result.status === "nao_extraido") {
        next[idx] = markFailedAttempt(edital, now, "saida_invalida");
        out.failed += 1;
      } else {
        next[idx] = applyExtraction(edital, result, { now, ...(parsed.modelo ? { modelo: parsed.modelo } : {}) });
        out.applied += 1;
      }
      log("extraction validated", { key: parsed.id, status: result.status, issues: result.issues.slice(0, 20) });
    }
    out.validKeys.push(key, textKey);
  }
  out.editais = next;
  return out;
}

const searchWrapper = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  modelo: z.string().regex(/^[A-Za-z0-9._-]{1,60}$/).optional(),
  falha: z.string().max(60).optional(),
  dados: z.unknown().optional(),
});

interface SearchOutcome {
  editais: Edital[];
  applied: number;
  validKeys: string[];
  invalidKeys: string[];
}

/**
 * Apply the web search files to the editais they reference. Same trust model as applyExtractions: size limits,
 * a strict wrapper, only the searched fields are read, and every quote is checked against the downloaded page.
 * It runs after the edital extractions of the same run, so an edital value always wins over a search value.
 */
async function applySearches(objects: ObjectStore, editais: Edital[], now: Date, log: (m: string, f?: Record<string, unknown>) => void): Promise<SearchOutcome> {
  const out: SearchOutcome = { editais, applied: 0, validKeys: [], invalidKeys: [] };
  const keys = (await objects.list(SEARCHES_PREFIX))
    .filter((k) => /^inbox\/searches\/[a-f0-9]{32}\.json$/.test(k))
    .sort()
    .slice(0, MAX_SEARCH_FILES);
  if (keys.length === 0) return out;
  const byDoc = new Map<string, number>();
  editais.forEach((e, i) => byDoc.set(documentKey(e.urlOriginal), i));
  const next = [...editais];
  for (const key of keys) {
    const body = await objects.get(key);
    const parsed = (() => {
      if (!body || body.byteLength > MAX_SEARCH_BYTES) return null;
      try {
        const w = searchWrapper.safeParse(JSON.parse(Buffer.from(body).toString("utf8")));
        return w.success ? w.data : null;
      } catch {
        return null;
      }
    })();
    const idx = parsed ? byDoc.get(parsed.id) : undefined;
    if (!parsed || idx === undefined) {
      out.invalidKeys.push(key);
      continue;
    }
    const edital = next[idx] as Edital;
    if ((edital.buscaTentativas ?? 0) >= MAX_SEARCH_ATTEMPTS) {
      out.invalidKeys.push(key);
      continue;
    }
    const sources = new Map<string, string | undefined>();
    const textKeys: string[] = [];
    for (const url of parsed.falha === undefined ? sourceUrlsOf(parsed.dados) : []) {
      const textKey = `${SEARCH_TEXT_PREFIX}${documentKey(url)}.txt`;
      textKeys.push(textKey);
      const bytes = await objects.get(textKey);
      sources.set(url, bytes && bytes.byteLength <= MAX_SEARCH_TEXT_BYTES ? Buffer.from(bytes).toString("utf8") : undefined);
    }
    const result = parsed.falha !== undefined || parsed.dados === undefined ? { extracao: {}, issues: ["saida_invalida"] } : validateSearch(parsed.dados, { now, publicadoEm: edital.publicadoEm, sources, orgao: edital.orgao, ...(edital.numeroEdital ? { numeroEdital: edital.numeroEdital } : {}), ...(edital.anoEdital ? { anoEdital: edital.anoEdital } : {}) });
    next[idx] = applySearch(edital, result, { now });
    out.applied += 1;
    log("search validated", { key: parsed.id, campos: Object.keys(result.extracao), issues: result.issues.slice(0, 20) });
    out.validKeys.push(key, ...textKeys);
  }
  out.editais = next;
  return out;
}

/** Longer than the Lambda timeout (5 min), so a live run is never overtaken; a crashed run frees itself after this. */
export const LOCK_TTL_SECONDS = 360;

/**
 * Runs the pipeline under a lock. When another run holds the lock, exits cleanly without touching
 * any data (the scheduler retries nothing, the next run in 6 hours or the next ingest picks up).
 */
export async function runPipeline(event: PipelineEvent, deps: PipelineDeps): Promise<PipelineSummary> {
  const log = deps.log ?? (() => undefined);
  const lock = deps.lock;
  if (!lock) return runUnlocked(event, deps);
  const owner = deps.runId ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  if (!(await lock.acquire(owner, LOCK_TTL_SECONDS, nowMs))) {
    log("lock held by another run, exiting without changes", { mode: event.mode });
    return { mode: event.mode, published: false, reason: "locked", total: 0, sources: {}, conflicts: 0 };
  }
  try {
    return await runUnlocked(event, deps);
  } finally {
    await lock.release(owner).catch((err: unknown) => log("lock release failed", { erro: errMessage(err) }));
  }
}

/** Same window as the NoSuccessIn13h alarm: two missed 6-hour runs plus slack. */
const HEADLESS_SILENCE_MS = 13 * 3_600_000;

async function runUnlocked(event: PipelineEvent, deps: PipelineDeps): Promise<PipelineSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? (() => undefined);
  const retry = {
    attempts: deps.retryAttempts ?? 3,
    baseMs: deps.retryBaseMs ?? 1000,
    sleep: deps.sleep ?? defaultSleep,
  };

  const prevEditaisBytes = await deps.objects.get(EDITAIS_KEY);
  const prevSet = parseServed(prevEditaisBytes);
  const prevMeta = parseMeta(await deps.objects.get(META_KEY));

  const results: SourceResult[] = [];
  const incoming: Edital[] = [];
  const extraStatus: Record<string, SourceStatus> = {};
  let inbox: InboxOutcome | null = null;
  let extractions: ExtractionOutcome | null = null;
  let searches: SearchOutcome | null = null;

  if (event.mode === "collect") {
    for (const c of deps.collectors) {
      try {
        const got = await withRetry(() => c.collect(now), retry);
        const valid = got.filter((e) => editalSchema.safeParse(e).success);
        if (valid.length < got.length) log("items dropped by schema", { fonte: c.fonte, dropped: got.length - valid.length });
        results.push({ fonte: c.fonte, ok: true, editais: valid });
        incoming.push(...valid);
      } catch (err) {
        log("source failed", { fonte: c.fonte, erro: errMessage(err) });
        results.push({ fonte: c.fonte, ok: false, editais: [], erro: errMessage(err) });
      }
    }
    if (deps.dispatch) {
      let d: DispatchResult;
      try {
        d = await deps.dispatch();
      } catch (err) {
        d = { status: "failed", reason: errMessage(err) };
      }
      // skipped: no dispatch token. GitHub's own schedule runs the collection, so the status its last ingest reported
      // stays; a status is only written when none exists yet.
      if (d.status === "skipped" && !prevMeta?.sources[HEADLESS_FONTE]) {
        extraStatus[HEADLESS_FONTE] = { status: "ignorado", count: 0, erro: d.reason.slice(0, 300) };
      } else if (d.status === "failed") extraStatus[HEADLESS_FONTE] = { status: "erro", count: 0, erro: d.reason.slice(0, 300) };
      // dispatched: the previous headless status stays until the ingest run reports.
    } else if (!prevMeta?.sources[HEADLESS_FONTE]) {
      extraStatus[HEADLESS_FONTE] = { status: "ignorado", count: 0, erro: "headless nao configurado" };
    }
    // The headless status is preserved between ingests, but not forever: if no ingest reported for 13 hours
    // (the NoSuccessIn13h window) the scheduled collection is dead and the source must show it. lastSuccessAt
    // and PublishSuccess follow the deterministic sources, so they cannot reveal this.
    const kept = prevMeta?.sources[HEADLESS_FONTE];
    if (kept && !extraStatus[HEADLESS_FONTE] && kept.status !== "ignorado") {
      const reported = kept.reportedAt ? new Date(kept.reportedAt).getTime() : Number.NaN;
      if (Number.isNaN(reported)) {
        // Meta written before reportedAt existed: start the clock now instead of guessing.
        extraStatus[HEADLESS_FONTE] = { ...kept, reportedAt: now.toISOString() };
      } else if (now.getTime() - reported > HEADLESS_SILENCE_MS) {
        extraStatus[HEADLESS_FONTE] = { status: "erro", count: 0, erro: "sem coleta headless há mais de 13 horas", reportedAt: kept.reportedAt };
      }
    }
  } else {
    inbox = await readInbox(deps.objects, now, event.headlessError);
    results.push(...inbox.results);
    incoming.push(...inbox.incoming);
    extraStatus[HEADLESS_FONTE] = inbox.status.status === "ignorado" ? inbox.status : { ...inbox.status, reportedAt: now.toISOString() };
  }

  // Dedupe against the store (the store holds every edital ever seen; the site gets the recent ones).
  const stored = await deps.items.loadAll();
  const storedById = new Map(stored.map((s) => [s.edital.id, s]));
  // The store is not the only memory of what the site serves. When it lacks an item the site still serves
  // (new or wrong table, lost rows), that item is seeded from the served editais.json, so a successful run
  // can never publish fewer items than the site had unless they left the 30 day window. Sample data is not
  // evidence and is never carried into a real publication.
  const known = new Set(stored.flatMap((s) => [s.edital.id, primaryKey(s.edital), secondaryKey(s.edital)]));
  const seeded = prevMeta?.sample === true ? [] : prevSet.filter((e) => ![e.id, primaryKey(e), secondaryKey(e)].some((k) => k !== null && known.has(k)));
  if (seeded.length > 0) log("store seeded from served editais.json", { count: seeded.length });
  let merged = mergeEditais([...stored.map((s) => s.edital), ...seeded], incoming);
  if (inbox) merged = applyClassification(merged, inbox.classifyFiles);
  if (event.mode === "ingest") {
    // A failure here must never block publication: the collected editais are published either way.
    try {
      extractions = await applyExtractions(deps.objects, merged, now, log);
      merged = extractions.editais;
    } catch (err) {
      log("extraction ingest failed", { erro: errMessage(err) });
    }
  }

  if (event.mode === "ingest") {
    try {
      searches = await applySearches(deps.objects, merged, now, log);
      merged = searches.editais;
    } catch (err) {
      log("search ingest failed", { erro: errMessage(err) });
    }
  }

  let conflicts = 0;
  if (results.some((r) => r.ok)) {
    for (const e of merged) {
      const before = storedById.get(e.id);
      const hash = contentHash(e);
      if (before && before.hash === hash) continue;
      const r = await deps.items.upsert(e, hash, before ? before.hash : null);
      if (r === "conflict") {
        conflicts += 1;
        log("conditional write conflict", { id: e.id });
      }
    }
  }

  const recent = merged.filter((e) => isRecent(e.publicadoEm, e.inscricoesAte, now));
  let decision = decidePublish(prevSet, recent, results);
  if (decision.publish) {
    const fresh = decision.editais.filter((e) => isRecent(e.publicadoEm, e.inscricoesAte, now));
    decision = fresh.length > 0 ? { ...decision, editais: fresh } : { ...decision, publish: false, reason: "no-valid-items", editais: prevSet };
  }

  // Sources that did not run keep their last known status.
  const sources: Record<string, SourceStatus> = { ...(prevMeta?.sources ?? {}), ...decision.sourceStatus, ...extraStatus };
  // "amostra" is the seed's stand-in for a source, not a collector. Once real data is published it no longer
  // contributes anything, so keeping its last "ok" would report a source that did not produce the served editais.
  if (decision.publish) delete sources[SAMPLE_SOURCE];
  // When nothing is published the served editais.json stays as it was, so meta must keep describing it:
  // sample data stays labelled as sample (a run with no data must never turn sample data into "real").
  const keepSample = !decision.publish && prevMeta?.sample === true;
  const meta: Meta = {
    ...buildMeta(decision, now, prevMeta?.lastSuccessAt ?? null, keepSample),
    sources,
    ...(keepSample && prevMeta?.banner ? { banner: prevMeta.banner } : {}),
  };

  if (decision.publish) {
    await publishAtomic(deps.objects, decision.editais, meta, now);
    for (const key of [...(inbox?.validKeys ?? []), ...(extractions?.validKeys ?? []), ...(searches?.validKeys ?? [])]) await deps.objects.delete(key);
  } else {
    // Keep the previous editais.json byte for byte; only record the failure in meta.json.
    await deps.objects.put(META_KEY, enc(metaSchema.parse(meta)), JSON_PUT);
  }
  for (const key of [...(inbox?.invalidKeys ?? []), ...(extractions?.invalidKeys ?? []), ...(searches?.invalidKeys ?? [])]) await deps.objects.delete(key);

  log("run finished", { mode: event.mode, published: decision.publish, reason: decision.reason, total: decision.editais.length });
  return {
    mode: event.mode,
    published: decision.publish,
    reason: decision.reason,
    total: decision.editais.length,
    sources,
    conflicts,
  };
}
