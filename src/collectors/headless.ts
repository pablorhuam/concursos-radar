import { z } from "zod";
import { classifyEdital } from "../core/classify.js";
import { editalId } from "../core/dedupe.js";
import { MAX_RAW_BYTES, parseHeadlessOutput, type HeadlessItem } from "../core/headless-output.js";
import { normalizeText } from "../core/normalize.js";
import { CARREIRA_IDS } from "../core/schema.js";
import type { CarreiraId, Edital } from "../core/types.js";

export const HEADLESS_FONTE = "headless";

/**
 * Exact arguments scripts/headless-collect.sh passes to kiro-cli (documented flags only,
 * see https://kiro.dev/docs/cli/headless/). The prompt goes through stdin. A test keeps the
 * script and this list in sync and asserts --trust-all-tools never appears.
 */
export const KIRO_HEADLESS_ARGS = ["chat", "--v3", "--no-interactive", "--trust-tools=web_search"] as const;

export interface HeadlessIngest {
  ok: boolean;
  editais: Edital[];
  /** Items dropped by validation, allowlist or bounds. */
  rejected: number;
  error?: string;
}

/**
 * Turn raw headless stdout into Editais. The output is untrusted: it goes through the zod
 * schema, the URL allowlist and size bounds, and the source id is forced to "headless".
 */
export function ingestHeadlessOutput(raw: string, now: Date): HeadlessIngest {
  const parsed = parseHeadlessOutput(raw);
  if (!parsed.ok) return { ok: false, editais: [], rejected: 0, error: parsed.error };
  const editais = parsed.editais.map((item) => itemToEdital(item, now));
  return { ok: true, editais, rejected: parsed.rejected.length };
}

const VALID_CARREIRAS = new Set<string>(CARREIRA_IDS);

function itemToEdital(item: HeadlessItem, now: Date): Edital {
  // Rules run first on the cargo name. The model's carreiraId only fills cargos no rule matched,
  // and only when it is in the closed list; anything else (unknown id, injection text) becomes "outras".
  const hints = item.cargos.map((c) => c.carreiraId);
  const cargosIn = item.cargos.map(({ carreiraId: _hint, ...rest }) => {
    void _hint;
    return rest;
  });
  const { edital: classified } = classifyEdital({
    id: "pending",
    fonte: HEADLESS_FONTE,
    urlOriginal: item.urlOriginal,
    orgao: item.orgao,
    esfera: item.esfera,
    uf: item.uf,
    ...(item.municipio ? { municipio: item.municipio } : {}),
    titulo: item.titulo,
    ...(item.banca ? { banca: item.banca } : {}),
    publicadoEm: item.publicadoEm,
    ...(item.inscricoesAte ? { inscricoesAte: item.inscricoesAte } : {}),
    ...(item.inscricoesDe ? { inscricoesDe: item.inscricoesDe } : {}),
    ...(item.vagas !== undefined ? { vagas: item.vagas } : {}),
    ...(item.numeroEdital ? { numeroEdital: item.numeroEdital } : {}),
    ...(item.anoEdital !== undefined ? { anoEdital: item.anoEdital } : {}),
    cargos: cargosIn,
    carreiras: [],
    status: "aberto",
    coletadoEm: now.toISOString(),
  } as Parameters<typeof classifyEdital>[0]);
  let usedHint = false;
  const cargos = classified.cargos.map((c, i) => {
    const hint = hints[i];
    if (c.carreiraId !== "outras" || !hint || hint === "outras" || !VALID_CARREIRAS.has(hint)) return c;
    usedHint = true;
    return { ...c, carreiraId: hint as CarreiraId };
  });
  const edital: Edital = usedHint
    ? { ...classified, cargos, carreiras: [...new Set(cargos.map((c) => c.carreiraId))], classificadoPor: "headless" }
    : classified;
  return { ...edital, id: editalId(edital) };
}

const classifyEnvelope = z.object({
  classificacoes: z.array(z.object({ nome: z.string().max(400), carreiraId: z.string().max(100) })).max(500),
});

export type CargoClassificationMap = Map<string, CarreiraId>;

/**
 * Parse classify-mode output. Keys are normalized cargo names. Names that were not requested
 * are ignored; an unknown carreira id becomes "outras". Returns null for unusable output.
 */
export function parseClassifyOutput(raw: string, requested: readonly string[]): CargoClassificationMap | null {
  if (Buffer.byteLength(raw, "utf8") > MAX_RAW_BYTES) return null;
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(raw);
  let json: unknown;
  try {
    json = JSON.parse(fenced?.[1] ?? raw);
  } catch {
    return null;
  }
  const env = classifyEnvelope.safeParse(json);
  if (!env.success) return null;
  const wanted = new Set(requested.map(normalizeText));
  const ids = new Set<string>(CARREIRA_IDS);
  const out: CargoClassificationMap = new Map();
  for (const c of env.data.classificacoes) {
    const key = normalizeText(c.nome);
    if (!wanted.has(key)) continue;
    out.set(key, ids.has(c.carreiraId) ? (c.carreiraId as CarreiraId) : "outras");
  }
  return out;
}
