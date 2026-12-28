import { isAllowedUrl } from "./allowlist.js";
import { CONFIDENCE_PUBLISH, CONFIDENCE_UNVERIFIED_CAP, normalizeWhitespace, validateExtraction } from "./extraction.js";
import { normalizeText } from "./normalize.js";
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
  /** Edital identity: a value is confirmado only if the page text mentions the orgao or the edital number. */
  orgao?: string;
  numeroEdital?: string;
  anoEdital?: number;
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

const MONTHS = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** True when the ISO day (yyyy-mm-dd) is written in the quote as dd/mm/yyyy, "d de <mes> de yyyy" or yyyy-mm-dd. */
function dateInQuote(iso: string, quote: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return false;
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const day = String(Number(d));
  const month = Number(mo);
  if (quote.includes(`${y}-${mo}-${d}`)) return true;
  const slash = new RegExp(`(?<!\\d)0?${day}[/.]0?${month}[/.]${y}(?!\\d)`);
  if (slash.test(quote)) return true;
  const name = MONTHS[month - 1];
  const written = new RegExp(`(?<!\\d)0?${day}\\s*(?:o|º|°)?(?:\\s*(?:,|e|a|ao)\\s*\\d{1,2}\\s*(?:o|º|°)?)*\\s+de\\s+${name}\\s+de\\s+${y}(?!\\d)`);
  return written.test(normalizeAccents(quote));
}

function normalizeAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");
}

/**
 * True when the amount appears in the quote by its digits with pt-BR separators (1.234,50 or 1234,50; 70 or 70,00)
 * AND next to a currency word: "R$" right before it (or before the first amount of a "a"/"e"/"ate" range) or "reais" right after.
 */
function moneyInQuote(n: number, quote: string): boolean {
  const cents = Math.round(n * 100);
  const int = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  const plain = String(int);
  const grouped = plain.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const forms = new Set([`${plain},${frac}`, `${grouped},${frac}`]);
  if (frac === "00") {
    forms.add(plain);
    forms.add(grouped);
  }
  const amount = "\\d{1,3}(?:\\.\\d{3})*(?:,\\d{2})?|\\d+(?:,\\d{2})?";
  const end = "(?![\\d]|[.,]\\d)";
  const start = "(?<![\\d.,])";
  for (const f of forms) {
    const num = f.replace(/\./g, "\\.");
    // "R$ 70", "R$70,00", or "70 reais".
    if (new RegExp(`R\\$\\s*${start}${num}${end}|${start}${num}${end}\\s*reais?\\b`, "i").test(quote)) return true;
    // Range "R$ <first> a|e|ate|-|– <num>": the second amount needs the first one's money format
    // (",dd" or not), or "reais" right after, and must not be followed by another word (vagas, dias, anos).
    const range = new RegExp(`R\\$\\s*(${amount})\\s*(?:a|e|ate|até|-|–)\\s*${start}${num}${end}(\\s*[\\p{L}]+)?`, "giu");
    for (const m of quote.matchAll(range)) {
      const first = m[1] ?? "";
      const word = (m[2] ?? "").trim().toLowerCase();
      if (word !== "") {
        if (/^reais?$/.test(word)) return true;
        continue;
      }
      if (/,\d{2}$/.test(first) === /,\d{2}$/.test(f)) return true;
    }
  }
  return false;
}

/** Every value of the field (both ends of a range, every level of a fee table) must be written in the quote. */
export function valueInQuote(field: SearchField, valor: unknown, quote: string): boolean {
  const q = quote.replace(/\u00a0/g, " ");
  if (typeof valor === "string") return dateInQuote(valor, q);
  if (valor === null || typeof valor !== "object") return false;
  const v = valor as Record<string, unknown>;
  if (field === "dataProva") return typeof v["de"] === "string" && typeof v["ate"] === "string" && dateInQuote(v["de"], q) && dateInQuote(v["ate"], q);
  const nums = [v["min"], v["max"], ...(Array.isArray(v["porNivel"]) ? (v["porNivel"] as Array<{ valor?: unknown }>).map((p) => p.valor) : [])];
  return nums.every((n) => typeof n === "number" && moneyInQuote(n, q));
}

/** True when the normalized words of `needle` appear as whole words, in order, in the normalized page. */
function hasWords(page: string, needle: string): boolean {
  return needle !== "" && ` ${page} `.includes(` ${needle} `);
}

/**
 * The page text names this edital: its orgao as whole words (at least 3 characters, so "SES" never matches inside
 * "sessões") AND, when the edital has a number, that number with its year (09/2026 is not 01/2026). Without a number
 * to compare, the orgao alone decides.
 */
function pageMentionsEdital(text: string, opts: SearchValidateOptions): boolean {
  const page = normalizeText(text);
  const orgao = opts.orgao ? normalizeText(opts.orgao) : "";
  if (orgao.length < 3 || !hasWords(page, orgao)) return false;
  const numero = opts.numeroEdital ? normalizeText(opts.numeroEdital) : "";
  if (numero === "") return true;
  const hasYear = /(?:^| )(?:19|20)\d{2}$/.test(numero);
  const full = hasYear ? numero : opts.anoEdital ? `${numero} ${opts.anoEdital}` : "";
  return full !== "" && hasWords(page, full);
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
    let status: string = c.status;
    let confianca = c.confianca;
    const cap = (max: number): void => {
      status = "nao_confirmado";
      confianca = Math.min(confianca, max);
    };
    if (!onAllowlist) cap(CONFIDENCE_OFF_ALLOWLIST_CAP);
    if (status === "confirmado" && !valueInQuote(f, c.valor, trecho)) {
      issues.push(`${f}:valor_fora_do_trecho`);
      cap(CONFIDENCE_UNVERIFIED_CAP);
    }
    if (status === "confirmado") {
      const page = opts.sources.get(url);
      if (page === undefined || !pageMentionsEdital(page, opts)) {
        issues.push(`${f}:pagina_de_outro_concurso`);
        cap(CONFIDENCE_OFF_ALLOWLIST_CAP);
      }
    }
    found[f] = {
      ...c,
      status,
      confianca,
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

/** A deterministic source already reported the value: legacy dates and the cargos' remuneracao. Search never replaces it. */
function hasLegacy(edital: Edital, f: SearchField): boolean {
  if (f === "inscricoesDe") return Boolean(edital.inscricoesDe);
  if (f === "inscricoesAte") return Boolean(edital.inscricoesAte);
  if (f === "remuneracao") return edital.cargos.some((c) => typeof c.remuneracao === "number");
  return false;
}

/**
 * Merge a search result into an edital. Rules:
 * - Only fields ABSENT from edital.extracao are filled, and never when a deterministic source already reported
 *   the value (legacy inscricoesDe / inscricoesAte / cargos[].remuneracao). An edital value, even nao_confirmado, is never overwritten.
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
    if (hasLegacy(edital, f)) continue;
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
