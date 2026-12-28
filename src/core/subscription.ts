import { z } from "zod";
import { cleanText, matches, NIVEL_IDS, type Filters } from "./filters.js";
import { CARREIRA_IDS, UFS, esferaSchema } from "./schema.js";
import type { Edital } from "./types.js";

/**
 * Subscription rules shared by the API, the digest and the web page. Pure: no crypto, no I/O, no Node
 * imports, so web/ can import it. Anything secret (tokens, hashing) lives in src/subscriptions/tokens.ts.
 */

export const CANAIS = ["email", "whatsapp"] as const;
export const FREQUENCIAS = ["cada-atualizacao", "diaria", "semanal"] as const;
export const canalSchema = z.enum(CANAIS);
export const frequenciaSchema = z.enum(FREQUENCIAS);
export type Canal = z.infer<typeof canalSchema>;
export type Frequencia = z.infer<typeof frequenciaSchema>;

export const DIGEST_CAP = 20;
export const CONFIRM_TTL_MS = 48 * 3_600_000;
/** Version of the consent text the person saw. Stored with the consent so a later wording change is traceable. */
export const CONSENT_TEXT_VERSION = "2026-01";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Run slots: every 6 hours from 00:00 UTC; daily at 11:00 UTC (08:00 Brasilia); weekly on Monday 11:00 UTC. */
const WINDOWS: Record<Frequencia, { length: number; offset: number; prefix: string }> = {
  "cada-atualizacao": { length: 6 * HOUR, offset: 0, prefix: "c" },
  diaria: { length: DAY, offset: 11 * HOUR, prefix: "d" },
  // 1970-01-05 was a Monday, so Monday 11:00 UTC is 4 days and 11 hours after the epoch.
  semanal: { length: 7 * DAY, offset: 4 * DAY + 11 * HOUR, prefix: "w" },
};

/** Identifier of the delivery window that contains `nowMs`. Same window means the digest was already handled. */
export function windowId(frequency: Frequencia, nowMs: number): string {
  const w = WINDOWS[frequency];
  return `${w.prefix}${Math.floor((nowMs - w.offset) / w.length)}`;
}

/** A subscriber is due when the current window differs from the last handled one. */
export function isDue(frequency: Frequencia, lastWindowId: string | undefined, nowMs: number): boolean {
  return lastWindowId !== windowId(frequency, nowMs);
}

/** Idempotency key of one digest: one per subscriber and window, so a retry or a double schedule never sends twice. */
export function digestKey(subscriberId: string, frequency: Frequencia, nowMs: number): string {
  return `${subscriberId}:${windowId(frequency, nowMs)}`;
}

export interface DigestSelection {
  /** Newest first, at most `cap`. */
  items: Edital[];
  /** How many matched in total; total - items.length are only on the site ("ver mais"). */
  total: number;
  /** Ids of every match (not only the shown ones), so the next digest does not repeat them. */
  matchedIds: string[];
}

/** Ids remembered per subscriber to avoid repeats. Public edital ids, no personal data. */
export const SENT_IDS_MAX = 300;
/**
 * A headless run can ingest an edital collected before the previous digest. Looking back this far, and skipping
 * ids already handled, means such an edital is still delivered once and nothing is delivered twice.
 */
export const LOOKBACK_MS = 12 * HOUR;

/**
 * Editais collected after `sinceIso` (minus the look-back) that match the subscriber's filters, were not handled
 * before and are still relevant (not closed), newest first. Matching uses the same function as the site filters.
 */
export function selectForDigest(editais: Edital[], filters: Filters, sinceIso: string, handled: readonly string[] = [], cap = DIGEST_CAP): DigestSelection {
  const since = Date.parse(sinceIso) - LOOKBACK_MS;
  const seen = new Set(handled);
  const hits = editais
    .filter((e) => e.status !== "encerrado" && Date.parse(e.coletadoEm) > since && !seen.has(e.id) && matches(e, filters))
    .sort((a, b) => Date.parse(b.coletadoEm) - Date.parse(a.coletadoEm) || a.id.localeCompare(b.id));
  return { items: hits.slice(0, cap), total: hits.length, matchedIds: hits.map((e) => e.id) };
}

// ---------- contact validation ----------

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\s]/;
const EMAIL_LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/** Lowercased address or null. ASCII only, no whitespace or control characters (CR/LF header injection), <= 254 chars. */
export function normalizeEmail(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (v.length < 6 || v.length > 254 || CONTROL.test(v)) return null;
  const at = v.indexOf("@");
  if (at < 1 || at !== v.lastIndexOf("@")) return null;
  const local = v.slice(0, at);
  const domain = v.slice(at + 1);
  if (local.length > 64 || !EMAIL_LOCAL.test(local)) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => l.length === 0 || l.length > 63 || !EMAIL_LABEL.test(l))) return null;
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1] ?? "")) return null;
  return v;
}

/**
 * Strict E.164 (+, country code not starting with 0, 8 to 15 digits). Spaces, dashes and parentheses are
 * stripped. Without a leading + a Brazilian national number (10 or 11 digits) gets +55.
 */
export function normalizePhone(raw: string): string | null {
  const v = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (v.length > 30 || /[\u0000-\u001f\u007f]/.test(v)) return null;
  const stripped = v.replace(/[\s\-().]/g, "");
  const e164 = /^\d{10,11}$/.test(stripped) ? `+55${stripped}` : stripped;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

export function normalizeContact(channel: Canal, raw: string): string | null {
  return channel === "email" ? normalizeEmail(raw) : normalizePhone(raw);
}

/** Log-safe form: a***@d***.com or +55******1234. Never reveals more than the first/last characters. */
export function maskContact(contact: string): string {
  const at = contact.indexOf("@");
  if (at > 0) {
    const local = contact.slice(0, at);
    const domain = contact.slice(at + 1);
    const dot = domain.lastIndexOf(".");
    const host = dot > 0 ? domain.slice(0, dot) : domain;
    const tld = dot > 0 ? domain.slice(dot) : "";
    return `${local.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
  }
  if (contact.length <= 6) return "***";
  return `${contact.slice(0, 3)}${"*".repeat(Math.max(3, contact.length - 7))}${contact.slice(-4)}`;
}

// ---------- request schemas ----------

const text = () =>
  z
    .string()
    .max(200)
    .transform((s) => cleanText(s));

/**
 * Same ids as the site filters (carreira, nivel, uf, esfera, cargo, escolaridade, cidade, orgao). Unknown
 * keys are rejected. Output is exactly the `Filters` shape the matcher uses.
 */
export const filtersInputSchema = z
  .strictObject({
    carreiras: z.array(z.enum(CARREIRA_IDS)).max(CARREIRA_IDS.length).default([]),
    niveis: z.array(z.enum(NIVEL_IDS as [string, ...string[]])).max(NIVEL_IDS.length).default([]),
    uf: z.union([z.enum(UFS), z.literal("")]).default(""),
    esfera: z.union([esferaSchema, z.literal("")]).default(""),
    cargo: text().default(""),
    escolaridade: text().default(""),
    cidade: text().default(""),
    orgao: text().default(""),
  })
  .transform((f): Filters => ({
    ...f,
    carreiras: [...new Set(f.carreiras)],
    niveis: [...new Set(f.niveis)],
  }));

const contactField = z.string().min(1).max(60);

export const subscribeRequestSchema = z
  .strictObject({
    channel: canalSchema,
    contact: contactField,
    frequency: frequenciaSchema,
    filters: filtersInputSchema.optional(),
    /** Explicit opt-in: the box must be ticked. A missing or false value is rejected. */
    consent: z.literal(true),
    consentTextVersion: z.string().min(1).max(20),
  })
  .transform((v, ctx) => {
    const contact = normalizeContact(v.channel, v.contact);
    if (contact === null) {
      ctx.addIssue({ code: "custom", path: ["contact"], message: "contato invalido" });
      return z.NEVER;
    }
    return { ...v, contact, filters: v.filters ?? filtersInputSchema.parse({}) };
  });

export const TOKEN_MAX = 120;
export const tokenSchema = z.string().min(20).max(TOKEN_MAX).regex(/^[A-Za-z0-9_.-]+$/);

export const tokenRequestSchema = z.strictObject({ token: tokenSchema });

export const manageUpdateSchema = z.strictObject({
  token: tokenSchema,
  frequency: frequenciaSchema.optional(),
  filters: filtersInputSchema.optional(),
  /** Changing the contact (or the channel) needs a new confirmation sent to the new contact. */
  channel: canalSchema.optional(),
  contact: contactField.optional(),
  /** Ask for a new confirmation message while the subscription is still pending. */
  resendConfirmation: z.literal(true).optional(),
});
