import { normalizeText } from "./normalize.js";
import type { Edital } from "./types.js";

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

export const ESFERAS = ["federal", "estadual", "municipal"];
/** Education levels offered as chips, in ascending order. */
export const NIVEL_OPTIONS = [
  { id: "fundamental", nome: "Fundamental" },
  { id: "medio", nome: "Médio" },
  { id: "tecnico", nome: "Técnico" },
  { id: "superior", nome: "Superior" },
] as const;
export const NIVEL_IDS: string[] = NIVEL_OPTIONS.map((n) => n.id);
export const MAX_TEXT = 120;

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

export function matches(e: Edital, f: Filters, skip?: Facet): boolean {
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
