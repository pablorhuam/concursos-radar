import { z } from "zod";
import { editalSchema, metaSchema } from "../src/core/schema.js";
import { dayKey, daysBetween, isRecent } from "../src/core/recency.js";
import type { Edital, Meta } from "../src/core/types.js";

const editaisEnvelopeSchema = z.union([z.object({ editais: z.array(z.unknown()) }), z.array(z.unknown())]);

export type LoadErrorKind = "rede" | "http" | "formato";

export class LoadError extends Error {
  constructor(
    readonly kind: LoadErrorKind,
    readonly detail: string,
  ) {
    super(`${kind}: ${detail}`);
  }
}

/**
 * Published editais.json is {"editais":[...]}; the legacy shape is a bare array. Both are accepted.
 * Each item is validated on its own: an invalid one is skipped and counted, the rest still render.
 * When every item is invalid the data format itself drifted, which is an error, not a partial list.
 */
export function parseEditaisFile(json: unknown): { editais: Edital[]; skipped: number } {
  const envelope = editaisEnvelopeSchema.safeParse(json);
  if (!envelope.success) throw new LoadError("formato", "editais.json inválido");
  const list = Array.isArray(envelope.data) ? envelope.data : envelope.data.editais;
  const editais: Edital[] = [];
  for (const item of list) {
    const r = editalSchema.safeParse(item);
    if (r.success) editais.push(r.data);
  }
  if (list.length > 0 && editais.length === 0) throw new LoadError("formato", "editais.json inválido");
  return { editais, skipped: list.length - editais.length };
}

export function parseMeta(json: unknown): Meta {
  const parsed = metaSchema.safeParse(json);
  if (!parsed.success) throw new LoadError("formato", "meta.json inválido");
  return parsed.data;
}

async function getJson(fetchImpl: typeof fetch, url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, { cache: "no-cache" });
  } catch {
    throw new LoadError("rede", url);
  }
  if (!res.ok) throw new LoadError("http", `${url} ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new LoadError("formato", `${url} nao e JSON`);
  }
}

/** Relative URLs: the published files sit next to index.html. */
export async function loadData(fetchImpl: typeof fetch): Promise<{ editais: Edital[]; skipped: number; meta: Meta }> {
  const [rawEditais, rawMeta] = await Promise.all([
    getJson(fetchImpl, "editais.json"),
    getJson(fetchImpl, "meta.json"),
  ]);
  return { ...parseEditaisFile(rawEditais), meta: parseMeta(rawMeta) };
}

/** Defense in depth: the server already filters, the client applies the same 30-day rule. Newest first. */
export function recentSorted(editais: Edital[], now: Date): Edital[] {
  return editais
    .filter((e) => isRecent(e.publicadoEm, e.inscricoesAte, now))
    .sort((a, b) => b.publicadoEm.localeCompare(a.publicadoEm));
}

export { EMPTY_FILTERS, applyFilters, buildQuery, careerCounts, parseQuery, type Filters } from "./filters.js";

/** Whole days until the last day of inscricoes (0 = last day is today); null when unknown. */
export function daysLeft(e: Edital, now: Date): number | null {
  return e.inscricoesAte ? daysBetween(now, e.inscricoesAte) : null;
}

export const NOVO_DAYS = 7;

export function isNovo(e: Edital, now: Date): boolean {
  const age = daysBetween(e.publicadoEm, now);
  return age >= 0 && age <= NOVO_DAYS;
}

/** dd/mm in Brasilia time. */
export function formatDM(input: string): string {
  const [, m, d] = dayKey(input).split("-");
  return `${d}/${m}`;
}
