import { z } from "zod";
import { isAllowedUrl } from "./allowlist.js";
import { dateOrDatetimeSchema, esferaSchema } from "./schema.js";

/** Hard limits: headless output is untrusted data. */
export const MAX_RAW_BYTES = 1_000_000;
export const MAX_ITEMS = 200;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

/** Bounded text with control and bidi characters removed. The content stays inert data. */
const text = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((s) => s.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(max));

const cargoItem = z.object({
  nome: text(200),
  escolaridade: text(100),
  remuneracao: z.number().nonnegative().max(10_000_000).optional(),
  /** Model suggestion from the closed taxonomy list. Untrusted: re-validated at ingest, never stored as is. */
  carreiraId: z.string().max(100).optional(),
});

/** Unknown keys are stripped (zod default); every field is bounded. */
export const headlessItemSchema = z.object({
  fonte: text(100),
  urlOriginal: z.string().max(2048).refine(isAllowedUrl, "url host not allowed"),
  orgao: text(200),
  esfera: esferaSchema,
  uf: z.string().regex(/^[A-Z]{2}$/),
  municipio: text(100).optional(),
  titulo: text(300),
  banca: text(100).optional(),
  publicadoEm: dateOrDatetimeSchema,
  inscricoesAte: dateOrDatetimeSchema.optional(),
  inscricoesDe: dateOrDatetimeSchema.optional(),
  vagas: z.number().int().nonnegative().max(1_000_000).optional(),
  numeroEdital: text(50).optional(),
  anoEdital: z.number().int().min(1990).max(2100).optional(),
  cargos: z.array(cargoItem).max(500),
});

export type HeadlessItem = z.infer<typeof headlessItemSchema>;

export interface HeadlessRejection {
  index: number;
  reason: string;
}

export type HeadlessParseResult =
  | { ok: true; editais: HeadlessItem[]; rejected: HeadlessRejection[] }
  | { ok: false; error: string };

function stripFence(raw: string): string {
  const m = /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(raw);
  return m?.[1] ?? raw;
}

/**
 * Parse the raw stdout of a Kiro headless run. Expected shape: {"editais": [...]}.
 * The envelope must be valid; each item is validated on its own, so one bad item
 * (for example a URL outside the allowlist) is rejected without discarding the rest.
 */
export function parseHeadlessOutput(raw: string): HeadlessParseResult {
  if (Buffer.byteLength(raw, "utf8") > MAX_RAW_BYTES) {
    return { ok: false, error: "output too large" };
  }
  let json: unknown;
  try {
    json = JSON.parse(stripFence(raw));
  } catch {
    return { ok: false, error: "output is not valid JSON" };
  }
  const envelope = z.object({ editais: z.array(z.unknown()).max(MAX_ITEMS) }).safeParse(json);
  if (!envelope.success) return { ok: false, error: "invalid envelope: expected {editais: [...]} within limits" };

  const editais: HeadlessItem[] = [];
  const rejected: HeadlessRejection[] = [];
  envelope.data.editais.forEach((item, index) => {
    const r = headlessItemSchema.safeParse(item);
    if (r.success) editais.push(r.data);
    else rejected.push({ index, reason: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300) });
  });
  return { ok: true, editais, rejected };
}
