import { S3Client } from "@aws-sdk/client-s3";
import { editalSchema } from "../core/schema.js";
import type { Edital } from "../core/types.js";
import { S3ObjectStore } from "../pipeline/aws.js";
import { runDigest, type DigestSummary } from "./digest.js";
import { buildRuntime, log, required } from "./runtime.js";

/**
 * editais.json is {editais:[...]} (current) or a bare array (legacy). Invalid items are skipped. A missing or unreadable
 * file, or one where every item is invalid, throws: closing every subscriber's window as "empty" because of a bad
 * file would silently drop a digest, so the run fails (and alarms) instead.
 */
export function parseEditais(bytes: Uint8Array | null): Edital[] {
  if (!bytes) throw new Error("editais.json not found");
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("editais.json is not valid JSON");
  }
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { editais?: unknown } | null)?.editais) ? (raw as { editais: unknown[] }).editais : null;
  if (!list) throw new Error("editais.json has an unknown shape");
  const out: Edital[] = [];
  for (const item of list) {
    const p = editalSchema.safeParse(item);
    if (p.success) out.push(p.data);
  }
  if (list.length > 0 && out.length === 0) throw new Error("editais.json has no valid item");
  return out;
}

/**
 * Scheduled digest (EventBridge Scheduler). Environment: SUBSCRIBERS_TABLE, SITE_BUCKET, SITE_URL_PARAM, SENDING_ENABLED,
 * PEPPER_PARAM, SUBSCRIPTION_MODE. Reads only editais.json from the site bucket.
 */
export async function handler(): Promise<DigestSummary> {
  const env = process.env;
  const rt = await buildRuntime(env);
  const objects = new S3ObjectStore(new S3Client({}), required(env, "SITE_BUCKET"));
  const editais = parseEditais(await objects.get("editais.json"));
  return runDigest({ store: rt.store, sender: rt.sender, pepper: rt.pepper, clock: rt.clock, siteBaseUrl: rt.siteBaseUrl, log }, editais);
}
