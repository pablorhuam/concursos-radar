import { createHash } from "node:crypto";
import { normalizeText } from "./normalize.js";
import { dayKey } from "./recency.js";
import type { Edital } from "./types.js";

function hash(parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
}

/** Primary key: orgao + numero/ano do edital + fonte. null when numero or ano is unknown. */
export function primaryKey(e: Pick<Edital, "orgao" | "fonte" | "numeroEdital" | "anoEdital">): string | null {
  if (!e.numeroEdital || e.anoEdital === undefined) return null;
  return hash(["p", normalizeText(e.orgao), normalizeText(e.numeroEdital), String(e.anoEdital), normalizeText(e.fonte)]);
}

/** Secondary key: orgao + titulo + data de abertura (inscricoesDe, falling back to publicadoEm). */
export function secondaryKey(e: Pick<Edital, "orgao" | "titulo" | "inscricoesDe" | "publicadoEm">): string {
  return hash(["s", normalizeText(e.orgao), normalizeText(e.titulo), dayKey(e.inscricoesDe ?? e.publicadoEm)]);
}

/** Stable id used as Edital.id. */
export function editalId(e: Parameters<typeof primaryKey>[0] & Parameters<typeof secondaryKey>[0]): string {
  return primaryKey(e) ?? secondaryKey(e);
}

function minDate(a: string, b: string): string {
  return dayKey(a) <= dayKey(b) ? a : b;
}

/**
 * Sources whose output is untrusted model output (web search). They never change what a deterministic
 * source already reported: no status, URL, title, deadline, cargos or publication date.
 */
export const UNTRUSTED_FONTES: readonly string[] = ["headless"];
const isUntrusted = (fonte: string): boolean => UNTRUSTED_FONTES.includes(fonte);

/** The only fields an untrusted observation may fill in on a trusted record, and only when the record lacks them. */
const FILL_ONLY_FIELDS = ["banca", "municipio", "vagas"] as const;

/** Merge an incoming observation into an existing item (same logical edital). */
export function mergeEdital(existing: Edital, incoming: Edital): Edital {
  const merged: Edital = { ...existing };
  if (isUntrusted(incoming.fonte) && !isUntrusted(existing.fonte)) {
    for (const f of FILL_ONLY_FIELDS) {
      if (merged[f] === undefined && incoming[f] !== undefined) Object.assign(merged, { [f]: incoming[f] });
    }
    merged.coletadoEm = incoming.coletadoEm > existing.coletadoEm ? incoming.coletadoEm : existing.coletadoEm;
    if (existing.cargos.length === 0 && incoming.cargos.length > 0) {
      merged.cargos = incoming.cargos;
      merged.carreiras = incoming.carreiras;
      merged.classificadoPor = incoming.classificadoPor;
    }
    return merged;
  }
  const fields = [
    "urlOriginal", "titulo", "banca", "municipio", "inscricoesAte", "inscricoesDe",
    "vagas", "status", "numeroEdital", "anoEdital",
  ] as const;
  for (const f of fields) {
    const v = incoming[f];
    if (v !== undefined) Object.assign(merged, { [f]: v });
  }
  // A deterministic source confirming a record first seen through headless takes it over (the id stays).
  if (isUntrusted(existing.fonte) && !isUntrusted(incoming.fonte)) merged.fonte = incoming.fonte;
  merged.publicadoEm = minDate(existing.publicadoEm, incoming.publicadoEm);
  merged.coletadoEm = incoming.coletadoEm > existing.coletadoEm ? incoming.coletadoEm : existing.coletadoEm;
  // A manual classification is never overwritten; otherwise take the incoming one when it has cargos.
  if (existing.classificadoPor !== "manual" && incoming.cargos.length > 0) {
    merged.cargos = incoming.cargos;
    merged.carreiras = incoming.carreiras;
    merged.classificadoPor = incoming.classificadoPor;
  }
  return merged;
}

/**
 * Merge incoming items into the existing list without duplicating.
 * Items match when the primary key matches, or else when the secondary key matches.
 * Result order: existing items first (updated in place), then new items.
 */
export function mergeEditais(existing: readonly Edital[], incoming: readonly Edital[]): Edital[] {
  const result: Edital[] = [...existing];
  const byPrimary = new Map<string, number>();
  const bySecondary = new Map<string, number>();
  const index = (e: Edital, i: number): void => {
    const p = primaryKey(e);
    if (p) byPrimary.set(p, i);
    bySecondary.set(secondaryKey(e), i);
  };
  result.forEach(index);
  for (const item of incoming) {
    const p = primaryKey(item);
    const i = (p ? byPrimary.get(p) : undefined) ?? bySecondary.get(secondaryKey(item));
    if (i === undefined) {
      result.push(item);
      index(item, result.length - 1);
    } else {
      const merged = mergeEdital(result[i] as Edital, item);
      result[i] = merged;
      index(merged, i);
    }
  }
  return result;
}
