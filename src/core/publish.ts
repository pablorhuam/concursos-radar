import { outrasRate } from "./classify.js";
import { editalSchema } from "./schema.js";
import type { Edital, Meta, SourceStatus } from "./types.js";

export interface SourceResult {
  fonte: string;
  ok: boolean;
  /** Items from this source (already normalized; revalidated here). */
  editais: Edital[];
  erro?: string;
}

export interface PublishDecision {
  publish: boolean;
  reason: "published" | "partial" | "no-valid-items" | "total-failure";
  /** What the site should serve: the new set when publishing, else the previous one. */
  editais: Edital[];
  sourceStatus: Record<string, SourceStatus>;
}

/**
 * Atomic publish rule.
 * - Items failing the schema are dropped.
 * - Total failure (no source ok) or an empty valid set: keep the previous JSON untouched.
 * - Partial failure: publish the valid new items plus the previous items of failed sources,
 *   with per-source status so the UI and meta can say which source failed.
 */
export function decidePublish(
  prevSet: readonly Edital[],
  newSet: readonly Edital[],
  sourceResults: readonly SourceResult[],
): PublishDecision {
  const sourceStatus: Record<string, SourceStatus> = {};
  for (const r of sourceResults) {
    sourceStatus[r.fonte] = r.ok
      ? { status: "ok", count: r.editais.length }
      : { status: "erro", count: 0, erro: (r.erro ?? "falha").slice(0, 300) };
  }
  const keep = (reason: PublishDecision["reason"]): PublishDecision => ({
    publish: false,
    reason,
    editais: [...prevSet],
    sourceStatus,
  });

  const anyOk = sourceResults.some((r) => r.ok);
  if (!anyOk) return keep("total-failure");

  const valid = newSet.filter((e) => editalSchema.safeParse(e).success);
  if (valid.length === 0) return keep("no-valid-items");

  const failed = new Set(sourceResults.filter((r) => !r.ok).map((r) => r.fonte));
  const have = new Set(valid.map((e) => e.id));
  const carried = prevSet.filter((e) => failed.has(e.fonte) && !have.has(e.id));
  return {
    publish: true,
    reason: failed.size > 0 ? "partial" : "published",
    editais: [...valid, ...carried],
    sourceStatus,
  };
}

export function buildMeta(
  decision: PublishDecision,
  now: Date,
  prevLastSuccessAt: string | null,
  sample = false,
): Meta {
  const porCarreira: Record<string, number> = {};
  for (const e of decision.editais) {
    for (const c of e.carreiras) porCarreira[c] = (porCarreira[c] ?? 0) + 1;
  }
  return {
    generatedAt: now.toISOString(),
    lastSuccessAt: decision.publish ? now.toISOString() : prevLastSuccessAt,
    sources: decision.sourceStatus,
    sample,
    counts: { total: decision.editais.length, porCarreira },
    outrasRate: outrasRate(decision.editais),
  };
}
