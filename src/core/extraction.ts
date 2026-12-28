import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeText } from "./normalize.js";
import { NIVEIS, UFS, extracaoSchema, nivelSchema } from "./schema.js";
import type { Edital, Extracao, ExtracaoStatus } from "./types.js";

/**
 * Pure validation of what the extraction model says about an edital document.
 *
 * The model output is untrusted data. Nothing from it is stored unless it passes the schema and the
 * plausibility rules below, and raw model prose is never stored (only typed values and a short quote).
 */

/**
 * Confidence needed for a field to be published as "confirmado". Documented decision: 0.85 keeps the
 * published-as-confirmed set to values the model is very sure about AND that were checked against the
 * document (the quote must occur in the text) AND that pass the plausibility rules. Everything else is
 * published flagged "nao_confirmado" and shown to the reader as not confirmed, with the official link.
 */
export const CONFIDENCE_PUBLISH = 0.85;
/** Confidence ceiling for a field whose source quote is missing or not found in the document. */
export const CONFIDENCE_UNVERIFIED_CAP = 0.5;
export const TRECHO_MAX = 300;
/** Retry budget per edital (fetch plus extract) before it stays "nao_extraido". */
export const MAX_ATTEMPTS = 3;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;
/** Markup, URLs and template characters never belong in an organ or city name. */
const SUSPICIOUS_TEXT = /[<>{}[\]`]|:\/\//;

/** Name of an edital document in the inbox: sha256(urlOriginal), first 32 hex chars (same formula in scripts/fetch-edital-text.mjs). */
export function documentKey(urlOriginal: string): string {
  return createHash("sha256").update(urlOriginal).digest("hex").slice(0, 32);
}

/** Collapse whitespace and drop control characters, so a quote can be compared to the document. */
export function normalizeWhitespace(s: string): string {
  return s.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
}

const rawField = z.object({
  valor: z.unknown(),
  confianca: z.number().min(0).max(1),
  trecho: z.string().max(2000).nullish(),
  pagina: z.number().int().positive().max(10_000).nullish(),
});
type RawField = z.infer<typeof rawField>;

export interface ValidateOptions {
  now: Date;
  /** Publication date of the edital: anchors the plausible year window [publicadoEm-1y, publicadoEm+3y]. */
  publicadoEm?: string;
  /** Text of the downloaded document. Without it no quote can be verified and nothing is confirmed. */
  sourceText?: string;
}

export interface ValidationResult {
  extracao: Extracao;
  status: Exclude<ExtracaoStatus, "pendente">;
  /** Short codes of what was dropped or flagged. Never contains model text. */
  issues: string[];
}

type Campo<T> = { valor: T; confianca: number; status: "confirmado" | "nao_confirmado"; trecho?: string; pagina?: number };

const dayOf = (v: string): string => v.slice(0, 10);

function parseYear(v: string): number {
  return Number(v.slice(0, 4));
}

interface Ctx {
  verify: (r: RawField) => boolean;
  minYear: number;
  maxYear: number;
  issues: string[];
}

/** Build one field. `check` returns false for a value that is implausible on its own (the field is dropped). */
function build<T>(
  name: string,
  raw: unknown,
  schema: z.ZodType<T>,
  ctx: Ctx,
  check: (v: T) => boolean = () => true,
): Campo<T> | undefined {
  if (raw === null || raw === undefined) return undefined;
  const f = rawField.safeParse(raw);
  if (!f.success) {
    ctx.issues.push(`${name}:formato`);
    return undefined;
  }
  const v = schema.safeParse(f.data.valor);
  if (!v.success) {
    ctx.issues.push(`${name}:schema`);
    return undefined;
  }
  if (!check(v.data)) {
    ctx.issues.push(`${name}:implausivel`);
    return undefined;
  }
  const verified = ctx.verify(f.data);
  if (!verified) ctx.issues.push(`${name}:trecho_nao_verificado`);
  const confianca = verified ? f.data.confianca : Math.min(f.data.confianca, CONFIDENCE_UNVERIFIED_CAP);
  const trecho = f.data.trecho ? normalizeWhitespace(f.data.trecho).slice(0, TRECHO_MAX) : undefined;
  return {
    valor: v.data,
    confianca,
    status: verified && confianca >= CONFIDENCE_PUBLISH ? "confirmado" : "nao_confirmado",
    ...(trecho ? { trecho } : {}),
    ...(f.data.pagina ? { pagina: f.data.pagina } : {}),
  };
}

const isoDate = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.iso.datetime({ offset: true })]);
const dayOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function validDay(v: string): boolean {
  const d = new Date(`${dayOf(v)}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dayOf(v);
}

function cleanText(max: number) {
  return z
    .string()
    .max(max * 2)
    .transform((s) => normalizeWhitespace(s))
    .pipe(z.string().min(1).max(max))
    .refine((s) => !SUSPICIOUS_TEXT.test(s), "markup");
}

/** Lowers a field to "nao_confirmado" (value kept) because it contradicts another field. */
function demote<T>(c: Campo<T> | undefined, issues: string[], name: string): Campo<T> | undefined {
  if (!c) return c;
  issues.push(`${name}:inconsistente`);
  return { ...c, status: "nao_confirmado", confianca: Math.min(c.confianca, CONFIDENCE_UNVERIFIED_CAP) };
}

export function validateExtraction(raw: unknown, opts: ValidateOptions): ValidationResult {
  const issues: string[] = [];
  const empty: ValidationResult = { extracao: {}, status: "nao_extraido", issues };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push("envelope");
    return empty;
  }
  const r = raw as Record<string, unknown>;

  const refMs = Date.parse(opts.publicadoEm ?? "");
  const ref = Number.isNaN(refMs) ? opts.now : new Date(refMs);
  const haystack = opts.sourceText === undefined ? undefined : normalizeWhitespace(opts.sourceText);
  const ctx: Ctx = {
    issues,
    minYear: ref.getUTCFullYear() - 1,
    maxYear: ref.getUTCFullYear() + 3,
    verify: (f) => {
      if (haystack === undefined || !f.trecho) return false;
      const q = normalizeWhitespace(f.trecho);
      return q.length >= 3 && haystack.includes(q);
    },
  };
  const inWindow = (v: string): boolean => validDay(v) && parseYear(v) >= ctx.minYear && parseYear(v) <= ctx.maxYear;
  const money = (v: number): boolean => v >= 0 && v <= 1000;
  const pay = (v: number): boolean => v >= 500 && v <= 100_000;

  let inscricoesDe = build("inscricoesDe", r["inscricoesDe"], isoDate, ctx, inWindow);
  let inscricoesAte = build("inscricoesAte", r["inscricoesAte"], isoDate, ctx, inWindow);
  let dataProva = build(
    "dataProva",
    r["dataProva"],
    z.union([dayOnly, z.object({ de: dayOnly, ate: dayOnly })]),
    ctx,
    (v) => (typeof v === "string" ? inWindow(v) : inWindow(v.de) && inWindow(v.ate) && v.de <= v.ate),
  );
  const taxaInscricao = build(
    "taxaInscricao",
    r["taxaInscricao"],
    z.object({
      min: z.number(),
      max: z.number(),
      porNivel: z.array(z.object({ nivel: nivelSchema, valor: z.number() })).max(5).optional(),
    }),
    ctx,
    (v) => money(v.min) && money(v.max) && v.min <= v.max && (v.porNivel ?? []).every((p) => money(p.valor)),
  );
  let isencaoDe = build("isencaoDe", r["isencaoDe"], isoDate, ctx, inWindow);
  let isencaoAte = build("isencaoAte", r["isencaoAte"], isoDate, ctx, inWindow);
  const remuneracao = build(
    "remuneracao",
    r["remuneracao"],
    z.object({ min: z.number(), max: z.number() }),
    ctx,
    (v) => pay(v.min) && pay(v.max) && v.min <= v.max,
  );
  const orgao = build("orgao", r["orgao"], cleanText(200), ctx);
  const uf = build("uf", r["uf"], z.enum(UFS), ctx);
  const cidades = build("cidades", r["cidades"], z.array(cleanText(100)).min(1).max(20), ctx);

  const cargos: NonNullable<Extracao["cargos"]> = [];
  if (Array.isArray(r["cargos"])) {
    for (const item of r["cargos"].slice(0, 100)) {
      const it = z.object({ nome: cleanText(200), nivel: z.unknown() }).safeParse(item);
      if (!it.success) {
        issues.push("cargos:schema");
        continue;
      }
      const nivel = build("cargos.nivel", it.data.nivel, nivelSchema, ctx);
      if (nivel) cargos.push({ nome: it.data.nome, nivel });
    }
  }

  // Cross-field consistency: the value is kept but flagged, never confirmed.
  const de = inscricoesDe?.valor;
  const ate = inscricoesAte?.valor;
  if (de && ate && dayOf(de) > dayOf(ate)) {
    inscricoesDe = demote(inscricoesDe, issues, "inscricoesDe");
    inscricoesAte = demote(inscricoesAte, issues, "inscricoesAte");
  }
  const prova = dataProva && (typeof dataProva.valor === "string" ? dataProva.valor : dataProva.valor.de);
  if (prova && de && dayOf(prova) < dayOf(de)) dataProva = demote(dataProva, issues, "dataProva");
  if (isencaoDe?.valor && isencaoAte?.valor && dayOf(isencaoDe.valor) > dayOf(isencaoAte.valor)) {
    isencaoDe = demote(isencaoDe, issues, "isencaoDe");
    isencaoAte = demote(isencaoAte, issues, "isencaoAte");
  }
  if (isencaoAte?.valor && ate && dayOf(isencaoAte.valor) > dayOf(ate)) {
    isencaoDe = demote(isencaoDe, issues, "isencaoDe");
    isencaoAte = demote(isencaoAte, issues, "isencaoAte");
  }

  const extracao: Extracao = {
    ...(inscricoesDe ? { inscricoesDe } : {}),
    ...(inscricoesAte ? { inscricoesAte } : {}),
    ...(dataProva ? { dataProva } : {}),
    ...(taxaInscricao ? { taxaInscricao } : {}),
    ...(isencaoDe ? { isencaoDe } : {}),
    ...(isencaoAte ? { isencaoAte } : {}),
    ...(remuneracao ? { remuneracao } : {}),
    ...(orgao ? { orgao } : {}),
    ...(uf ? { uf } : {}),
    ...(cidades ? { cidades } : {}),
    ...(cargos.length > 0 ? { cargos } : {}),
  };
  // Final guard: whatever was built must satisfy the stored schema.
  const parsed = extracaoSchema.safeParse(extracao);
  if (!parsed.success) {
    issues.push("schema_final");
    return empty;
  }
  return { extracao: parsed.data, status: summarize(parsed.data), issues };
}

/** Fields the reader needs per edital (item 3). Isencao is not required: many editais have none. */
const KEY_FIELDS = ["inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "remuneracao"] as const;

/**
 * "ok": every key field is present and confirmado. "nao_extraido": nothing usable. "parcial": the rest.
 */
export function summarize(e: Extracao): Exclude<ExtracaoStatus, "pendente"> {
  const any = Object.values(e).some((v) => v !== undefined && (!Array.isArray(v) || v.length > 0));
  if (!any) return "nao_extraido";
  return KEY_FIELDS.every((k) => e[k]?.status === "confirmado") ? "ok" : "parcial";
}

const SCALAR_FIELDS = [
  "inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "isencaoDe", "isencaoAte",
  "remuneracao", "orgao", "uf", "cidades",
] as const;

/** Legacy values the deterministic sources reported, for the precedence rule. */
function legacyValue(edital: Edital, f: (typeof SCALAR_FIELDS)[number]): string | undefined {
  switch (f) {
    case "inscricoesDe": return edital.inscricoesDe ? dayOf(edital.inscricoesDe) : undefined;
    case "inscricoesAte": return edital.inscricoesAte ? dayOf(edital.inscricoesAte) : undefined;
    case "orgao": return normalizeText(edital.orgao);
    case "uf": return edital.uf;
    default: return undefined;
  }
}

function extractedValue(c: { valor: unknown }, f: (typeof SCALAR_FIELDS)[number]): string | undefined {
  if (typeof c.valor !== "string") return undefined;
  if (f === "orgao") return normalizeText(c.valor);
  return f === "uf" ? c.valor : dayOf(c.valor);
}

/**
 * Merge a validation result into an edital. Rules:
 * - id, urlOriginal, status and every legacy field are never changed (the model cannot touch identity).
 * - A field that disagrees with a value a deterministic source already reported is dropped unless it is confirmado.
 * - A previously confirmado field is never replaced by a nao_confirmado one (a worse re-run cannot downgrade),
 *   unless the old value came from the web search (origem "busca"): the edital always wins over the search.
 * - A confirmado education level fills cargo.nivel only where the cargo has none.
 * - extracaoStatus and the attempt counter always move, so a failing edital stops being retried after MAX_ATTEMPTS.
 */
export function applyExtraction(edital: Edital, result: ValidationResult, meta: { now: Date; modelo?: string }): Edital {
  const prev = edital.extracao ?? {};
  const next: Record<string, unknown> = { ...prev };
  for (const f of SCALAR_FIELDS) {
    const incoming = result.extracao[f];
    if (!incoming) continue;
    const known = legacyValue(edital, f);
    if (incoming.status !== "confirmado" && known !== undefined && extractedValue(incoming, f) !== known) continue;
    const old = prev[f];
    // A value found by web search never blocks the edital: whatever the document yields replaces it.
    if (old?.origem !== "busca" && old?.status === "confirmado" && incoming.status !== "confirmado") continue;
    next[f] = incoming;
  }
  if (result.extracao.cargos) next["cargos"] = result.extracao.cargos;
  const extracao = extracaoSchema.parse(next);

  const niveis = new Map<string, (typeof NIVEIS)[number]>();
  for (const c of extracao.cargos ?? []) if (c.nivel.status === "confirmado") niveis.set(normalizeText(c.nome), c.nivel.valor);
  const cargos = edital.cargos.map((c) => {
    const n = niveis.get(normalizeText(c.nome));
    return c.nivel === undefined && n ? { ...c, nivel: n } : c;
  });

  const status: ExtracaoStatus = Object.keys(extracao).length === 0 ? "nao_extraido" : summarize(extracao);
  const { extracaoMotivo: _motivo, ...rest } = edital;
  void _motivo;
  return {
    ...rest,
    cargos,
    ...(Object.keys(extracao).length > 0 ? { extracao } : {}),
    extracaoStatus: status,
    extraidoEm: meta.now.toISOString(),
    ...(meta.modelo ? { modelo: meta.modelo.slice(0, 60) } : {}),
    extracaoTentativas: Math.min((edital.extracaoTentativas ?? 0) + 1, 100),
  };
}

/** True when the extraction holds something that came from the edital (values found by web search do not count). */
function hasEditalData(e: Extracao | undefined): boolean {
  return Object.values(e ?? {}).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v.origem !== "busca"));
}

/** Marks an attempt that produced nothing usable (invalid output, no text, robots). Never removes earlier data. */
export function markFailedAttempt(edital: Edital, now: Date, motivo: string): Edital {
  return {
    ...edital,
    extracaoStatus: hasEditalData(edital.extracao) ? "parcial" : "nao_extraido",
    extraidoEm: now.toISOString(),
    extracaoTentativas: Math.min((edital.extracaoTentativas ?? 0) + 1, 100),
    extracaoMotivo: motivo.replace(/[^a-z0-9_:.-]/gi, "_").slice(0, 60),
  };
}

/** Editais that still need an extraction attempt, oldest unprocessed first (used by the fetch script). */
export function needsExtraction(e: Pick<Edital, "extracaoStatus" | "extracaoTentativas" | "extraidoEm" | "coletadoEm">): boolean {
  if ((e.extracaoTentativas ?? 0) >= MAX_ATTEMPTS) return false;
  return e.extracaoStatus === undefined || e.extracaoStatus === "pendente" || e.extracaoStatus === "nao_extraido";
}
