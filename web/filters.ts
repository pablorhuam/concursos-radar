import { CARREIRA_IDS } from "../src/core/schema.js";
import { normalizeText } from "../src/core/normalize.js";
import { ESFERAS, NIVEL_IDS, facetView, matches, textFilter, type Facet, type Filters } from "../src/core/filters.js";
import type { Edital } from "../src/core/types.js";

// Filter semantics live in src/core/filters.ts so the subscription digest matches exactly like the page.
export { EMPTY_FILTERS, NIVEL_OPTIONS, applyFilters, cleanText, facetView, niveisFromTexto, textFilter, type Facet, type FacetView, type Filters } from "../src/core/filters.js";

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
