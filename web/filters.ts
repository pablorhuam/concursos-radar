import { CARREIRA_IDS } from "../src/core/schema.js";
import { normalizeText } from "../src/core/normalize.js";
import type { Edital } from "../src/core/types.js";

/**
 * Filters of the page. Semantics: AND across filter types, OR inside a multi-select (carreira, nivel).
 * Every value comes from the URL, so everything is validated and length-limited before use.
 */
export interface Filters {
  carreiras: string[];
  uf: string;
  esfera: string;
  /** Free text over cargo names, accent and case insensitive, every word must appear. */
  cargo: string;
  niveis: string[];
  escolaridade: string;
  cidade: string;
  orgao: string;
}

export const EMPTY_FILTERS: Filters = { carreiras: [], uf: "", esfera: "", cargo: "", niveis: [], escolaridade: "", cidade: "", orgao: "" };

const ESFERAS = ["federal", "estadual", "municipal"];
/** Education levels offered as chips, in ascending order. */
export const NIVEL_OPTIONS = [
  { id: "fundamental", nome: "Fundamental" },
  { id: "medio", nome: "Médio" },
  { id: "tecnico", nome: "Técnico" },
  { id: "superior", nome: "Superior" },
] as const;
const NIVEL_IDS: string[] = NIVEL_OPTIONS.map((n) => n.id);
const MAX_TEXT = 120;

/** Trimmed, control characters removed, length capped. Never throws. */
export function cleanText(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

/** Text value that matters only when it has letters or digits (a lone "%" or "-" is ignored). */
export function textFilter(raw: string | null): string {
  const v = cleanText(raw ?? "");
  return normalizeText(v) === "" ? "" : v;
}

function listParam(raw: string | null, allowed: readonly string[]): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s, i, all) => allowed.includes(s) && all.indexOf(s) === i);
}

/**
 * ?carreira=a,b&uf=SP&esfera=federal&cargo=analista&nivel=superior,medio&escolaridade=...&cidade=...&orgao=...
 * Unknown or malformed values are ignored.
 */
export function parseQuery(search: string): Filters {
  const p = new URLSearchParams(search);
  const uf = (p.get("uf") ?? "").toUpperCase();
  const esfera = p.get("esfera") ?? "";
  return {
    carreiras: listParam(p.get("carreira"), CARREIRA_IDS),
    uf: /^[A-Z]{2}$/.test(uf) ? uf : "",
    esfera: ESFERAS.includes(esfera) ? esfera : "",
    cargo: textFilter(p.get("cargo")),
    niveis: listParam(p.get("nivel"), NIVEL_IDS),
    escolaridade: textFilter(p.get("escolaridade")),
    cidade: textFilter(p.get("cidade")),
    orgao: textFilter(p.get("orgao")),
  };
}

export function buildQuery(f: Filters): string {
  const parts: string[] = [];
  if (f.carreiras.length) parts.push(`carreira=${f.carreiras.join(",")}`);
  if (f.uf) parts.push(`uf=${f.uf}`);
  if (f.esfera) parts.push(`esfera=${f.esfera}`);
  if (f.cargo) parts.push(`cargo=${encodeURIComponent(f.cargo)}`);
  if (f.niveis.length) parts.push(`nivel=${f.niveis.join(",")}`);
  if (f.escolaridade) parts.push(`escolaridade=${encodeURIComponent(f.escolaridade)}`);
  if (f.cidade) parts.push(`cidade=${encodeURIComponent(f.cidade)}`);
  if (f.orgao) parts.push(`orgao=${encodeURIComponent(f.orgao)}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

/** Number of active filters (a multi-select with two values counts two). */
export function activeCount(f: Filters): number {
  return (
    f.carreiras.length + f.niveis.length + [f.uf, f.esfera, f.cargo, f.escolaridade, f.cidade, f.orgao].filter(Boolean).length
  );
}

/** What the filters see of one edital. Derived once per edital, never stored in the published data. */
export interface FacetView {
  /** Normalized cargo names joined, for the text search. */
  cargosTexto: string;
  niveis: Set<string>;
  /** normalized key -> display label */
  escolaridades: Map<string, string>;
  cidades: Map<string, string>;
  orgaoKey: string;
}

const cache = new WeakMap<Edital, FacetView>();

/** Maps free text like "Ensino Médio" to level ids. Only explicit words count; nothing is guessed. */
export function niveisFromTexto(texto: string): string[] {
  const t = normalizeText(texto);
  const out: string[] = [];
  if (/\bfundamental\b/.test(t)) out.push("fundamental");
  if (/\bmedio\b/.test(t)) out.push("medio");
  if (/\btecnico\b/.test(t)) out.push("tecnico");
  if (/\bsuperior\b/.test(t)) out.push("superior");
  return out;
}

/**
 * Facet values: a confirmed extraction first, then the legacy fields (cargo.nivel, cargo.escolaridade, municipio).
 * A field that is only "nao_confirmado" never feeds a filter, so a wrong guess cannot hide or surface an edital.
 * orgao and uf are required legacy fields that extraction never overrides.
 */
export function facetView(e: Edital): FacetView {
  const hit = cache.get(e);
  if (hit) return hit;
  const nomes = [...e.cargos.map((c) => c.nome), ...(e.extracao?.cargos ?? []).map((c) => c.nome)];
  const niveis = new Set<string>();
  const escolaridades = new Map<string, string>();
  for (const c of e.cargos) {
    if (c.nivel) niveis.add(c.nivel);
    for (const n of niveisFromTexto(c.escolaridade)) niveis.add(n);
    const key = normalizeText(c.escolaridade);
    if (key && !escolaridades.has(key)) escolaridades.set(key, cleanText(c.escolaridade));
  }
  for (const c of e.extracao?.cargos ?? []) if (c.nivel.status === "confirmado") niveis.add(c.nivel.valor);
  const cidades = new Map<string, string>();
  const addCidade = (nome: string) => {
    const key = normalizeText(nome);
    if (key && !cidades.has(key)) cidades.set(key, cleanText(nome));
  };
  if (e.municipio) addCidade(e.municipio);
  const ex = e.extracao?.cidades;
  if (ex && ex.status === "confirmado") ex.valor.forEach(addCidade);
  const view: FacetView = { cargosTexto: normalizeText(nomes.join(" ")), niveis, escolaridades, cidades, orgaoKey: normalizeText(e.orgao) };
  cache.set(e, view);
  return view;
}

export type Facet = "carreira" | "uf" | "esfera" | "cargo" | "nivel" | "escolaridade" | "cidade" | "orgao";

function matches(e: Edital, f: Filters, skip?: Facet): boolean {
  const v = facetView(e);
  if (skip !== "uf" && f.uf && e.uf !== f.uf) return false;
  if (skip !== "esfera" && f.esfera && e.esfera !== f.esfera) return false;
  if (skip !== "carreira" && f.carreiras.length && !e.carreiras.some((c) => f.carreiras.includes(c))) return false;
  if (skip !== "cargo" && f.cargo) {
    const words = normalizeText(f.cargo).split(" ");
    if (!words.every((w) => v.cargosTexto.includes(w))) return false;
  }
  if (skip !== "nivel" && f.niveis.length && !f.niveis.some((n) => v.niveis.has(n))) return false;
  if (skip !== "escolaridade" && f.escolaridade && !v.escolaridades.has(normalizeText(f.escolaridade))) return false;
  if (skip !== "cidade" && f.cidade && !v.cidades.has(normalizeText(f.cidade))) return false;
  if (skip !== "orgao" && f.orgao && v.orgaoKey !== normalizeText(f.orgao)) return false;
  return true;
}

export function applyFilters(list: Edital[], f: Filters): Edital[] {
  return list.filter((e) => matches(e, f));
}

function values(e: Edital, facet: Facet): Map<string, string> {
  const v = facetView(e);
  switch (facet) {
    case "carreira":
      return new Map(e.carreiras.map((c) => [c, c]));
    case "uf":
      return new Map([[e.uf, e.uf]]);
    case "esfera":
      return new Map([[e.esfera, e.esfera]]);
    case "nivel":
      return new Map([...v.niveis].map((n) => [n, n]));
    case "escolaridade":
      return v.escolaridades;
    case "cidade":
      return v.cidades;
    case "orgao":
      return new Map([[v.orgaoKey, e.orgao]]);
    case "cargo":
      return new Map();
  }
}

export interface FacetOption {
  /** Value to store in the filter and the URL. */
  value: string;
  /** Matching key (normalized for text facets). */
  key: string;
  count: number;
}

/**
 * Options of one facet with counts computed under every OTHER active filter (the facet's own selection is
 * ignored, so a count says how many editais choosing that option would show). The option universe is every
 * value in the data, except cidade which only lists cities of the selected state. Values selected in the
 * filter but absent from the data stay listed with count 0, so a shared link never loses its selection.
 */
export function facetOptions(list: Edital[], f: Filters, facet: Exclude<Facet, "cargo">): FacetOption[] {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const e of list) {
    if (facet === "cidade" && f.uf && e.uf !== f.uf) continue;
    const vals = values(e, facet);
    for (const [key, label] of vals) if (!labels.has(key)) labels.set(key, label);
    if (!matches(e, f, facet)) continue;
    for (const key of vals.keys()) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const selected: string[] =
    facet === "carreira" ? f.carreiras : facet === "nivel" ? f.niveis : [f[facet === "uf" ? "uf" : facet === "esfera" ? "esfera" : facet]].filter(Boolean);
  for (const s of selected) {
    const key = facet === "escolaridade" || facet === "cidade" || facet === "orgao" ? normalizeText(s) : s;
    if (!labels.has(key)) labels.set(key, s);
  }
  return [...labels]
    .map(([key, label]) => ({ key, value: label, count: counts.get(key) ?? 0 }))
    .sort((a, b) => a.value.localeCompare(b.value, "pt-BR"));
}

/** Career chip counts: every other filter applies, the career selection does not. */
export function careerCounts(list: Edital[], f: Filters): Record<string, number> {
  const out: Record<string, number> = {};
  for (const o of facetOptions(list, f, "carreira")) if (o.count > 0) out[o.key] = o.count;
  return out;
}
