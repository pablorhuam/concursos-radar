import { isAllowedUrl } from "./allowlist.js";
import { CONFIDENCE_PUBLISH, CONFIDENCE_UNVERIFIED_CAP, normalizeWhitespace, validateExtraction } from "./extraction.js";
import { extracaoSchema } from "./schema.js";
import type { Edital, Extracao } from "./types.js";

/**
 * Web search fallback for fields the edital did not give.
 *
 * What the search model says is untrusted data, exactly like the extraction output: only the fields below are
 * read, each one must name an https source page and quote it, and the quote is checked against the page text a
 * deterministic script downloaded (the model never provides the text). Values keep their origin (origem "busca"
 * and fonteUrl), so readers can tell them from values read in the edital.
 */

/** The only fields the search may fill. Identity (id, urlOriginal, status), orgao, uf, cidades and cargos are never searched. */
export const SEARCH_FIELDS = ["inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "isencaoDe", "isencaoAte", "remuneracao"] as const;
export type SearchField = (typeof SEARCH_FIELDS)[number];

/** Search budget per edital; after this many results (valid or not) the edital is not searched again. */
export const MAX_SEARCH_ATTEMPTS = 3;
/** Ceiling for a confirmed-looking value whose source host is not on the allowlist (below CONFIDENCE_PUBLISH). */
export const CONFIDENCE_OFF_ALLOWLIST_CAP = CONFIDENCE_PUBLISH - 0.01;
export const FONTE_URL_MAX = 500;

export interface SearchValidateOptions {
  now: Date;
  publicadoEm?: string;
  /** Downloaded page text per fonteUrl. A missing or undefined entry means the page could not be read. */
  sources: ReadonlyMap<string, string | undefined>;
}

export interface SearchResult {
  extracao: Extracao;
  /** Short codes of what was dropped or flagged. Never contains model text. */
  issues: string[];
}

/** A source URL is usable only as an https URL without credentials or port, short and without whitespace. */
export function parseSourceUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length === 0 || v.length > FONTE_URL_MAX || /\s/.test(v)) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "" || u.hostname === "") return undefined;
  } catch {
    return undefined;
  }
  return v;
}

/** Fonte URLs the search output names, for the scripts and the ingest to look their text up. Only searched fields count. */
export function sourceUrlsOf(dados: unknown, max = 5): string[] {
  if (dados === null || typeof dados !== "object" || Array.isArray(dados)) return [];
  const out = new Set<string>();
  for (const f of SEARCH_FIELDS) {
    const field = (dados as Record<string, unknown>)[f];
    if (field === null || typeof field !== "object" || Array.isArray(field)) continue;
    const url = parseSourceUrl((field as Record<string, unknown>)["fonteUrl"]);
    if (url) out.add(url);
    if (out.size >= max) break;
  }
  return [...out];
}

export function validateSearch(raw: unknown, opts: SearchValidateOptions): SearchResult {
  const issues: string[] = [];
  const found: Record<string, unknown> = {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { extracao: {}, issues: ["envelope"] };
  const r = raw as Record<string, unknown>;
  for (const f of SEARCH_FIELDS) {
    const item = r[f];
    if (item === null || item === undefined) continue;
    if (typeof item !== "object" || Array.isArray(item)) {
      issues.push(`${f}:formato`);
      continue;
    }
    const field = item as Record<string, unknown>;
    const url = parseSourceUrl(field["fonteUrl"]);
    if (!url) {
      issues.push(`${f}:sem_fonte`);
      continue;
    }
    const trecho = typeof field["trecho"] === "string" ? normalizeWhitespace(field["trecho"]) : "";
    if (trecho.length < 3) {
      issues.push(`${f}:sem_trecho`);
      continue;
    }
    // Reuses the edital validation: schema, plausibility windows and the quote check against the page text.
    const res = validateExtraction(
      { [f]: { valor: field["valor"], confianca: field["confianca"], trecho, pagina: field["pagina"] } },
      { now: opts.now, ...(opts.publicadoEm ? { publicadoEm: opts.publicadoEm } : {}), ...(opts.sources.get(url) !== undefined ? { sourceText: opts.sources.get(url) as string } : {}) },
    );
    const c = res.extracao[f];
    if (!c) {
      issues.push(...res.issues.filter((i) => i.startsWith(`${f}:`)), `${f}:descartado`);
      continue;
    }
    issues.push(...res.issues);
    const onAllowlist = isAllowedUrl(url);
    if (!onAllowlist) issues.push(`${f}:fonte_fora_da_lista`);
    found[f] = {
      ...c,
      ...(onAllowlist ? {} : { status: "nao_confirmado", confianca: Math.min(c.confianca, CONFIDENCE_OFF_ALLOWLIST_CAP) }),
      origem: "busca",
      fonteUrl: url,
    };
  }
  const parsed = extracaoSchema.safeParse(found);
  if (!parsed.success) return { extracao: {}, issues: [...issues, "schema_final"] };
  return { extracao: parsed.data, issues };
}

const dayOf = (v: string): string => v.slice(0, 10);

type Mutable = Record<string, { valor: unknown; status: string; confianca: number; origem?: string } | undefined>;

/** A busca value that contradicts another date is kept but never confirmed. Edital values are never touched. */
function demoteContradictions(next: Mutable, edital: Edital): void {
  const val = (k: string, legacy?: string): string | undefined => {
    const v = next[k]?.valor;
    return typeof v === "string" ? v : legacy;
  };
  const demote = (k: string): void => {
    const c = next[k];
    if (c?.origem === "busca") next[k] = { ...c, status: "nao_confirmado", confianca: Math.min(c.confianca, CONFIDENCE_UNVERIFIED_CAP) };
  };
  const de = val("inscricoesDe", edital.inscricoesDe);
  const ate = val("inscricoesAte", edital.inscricoesAte);
  if (de && ate && dayOf(de) > dayOf(ate)) {
    demote("inscricoesDe");
    demote("inscricoesAte");
  }
  const p = next["dataProva"]?.valor;
  const prova = typeof p === "string" ? p : p && typeof p === "object" ? (p as { de: string }).de : undefined;
  if (prova && de && dayOf(prova) < dayOf(de)) demote("dataProva");
  const ide = val("isencaoDe");
  const iate = val("isencaoAte");
  if (ide && iate && dayOf(ide) > dayOf(iate)) {
    demote("isencaoDe");
    demote("isencaoAte");
  }
  if (iate && ate && dayOf(iate) > dayOf(ate)) {
    demote("isencaoDe");
    demote("isencaoAte");
  }
}

/**
 * Merge a search result into an edital. Rules:
 * - Only fields ABSENT from edital.extracao are filled, and never when a deterministic source already reported
 *   the value (legacy inscricoesDe / inscricoesAte). An edital value, even nao_confirmado, is never overwritten.
 * - The one exception is a busca value that is still nao_confirmado: a later confirmado busca value replaces it.
 * - id, urlOriginal, status and every legacy field are never changed.
 * - extracaoStatus is left alone: needsExtraction keeps retrying the edital itself, and a later edital value wins.
 * - buscaTentativas moves on every applied result (also an empty one), so the search stops after MAX_SEARCH_ATTEMPTS.
 */
export function applySearch(edital: Edital, result: SearchResult, meta: { now: Date }): Edital {
  const attempts = edital.buscaTentativas ?? 0;
  if (attempts >= MAX_SEARCH_ATTEMPTS) return edital;
  const prev = (edital.extracao ?? {}) as Mutable;
  const next: Mutable = { ...prev };
  for (const f of SEARCH_FIELDS) {
    const incoming = result.extracao[f];
    if (!incoming) continue;
    if ((f === "inscricoesDe" && edital.inscricoesDe) || (f === "inscricoesAte" && edital.inscricoesAte)) continue;
    const old = prev[f];
    const replaceable = old?.origem === "busca" && old.status === "nao_confirmado" && incoming.status === "confirmado";
    if (old && !replaceable) continue;
    next[f] = incoming as Mutable[string];
  }
  demoteContradictions(next, edital);
  const extracao = extracaoSchema.parse(next);
  return {
    ...edital,
    ...(Object.keys(extracao).length > 0 ? { extracao } : {}),
    buscaTentativas: Math.min(attempts + 1, MAX_SEARCH_ATTEMPTS),
    buscaEm: meta.now.toISOString(),
  };
}
