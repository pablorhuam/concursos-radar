import { z } from "zod";

export const CARREIRA_IDS = [
  "administrativa",
  "fiscal-tributaria",
  "juridica",
  "policial-seguranca",
  "saude",
  "educacao-magisterio",
  "tecnologia-informacao",
  "engenharia-arquitetura",
  "controle-auditoria",
  "bancaria",
  "legislativa",
  "militar-forcas-armadas",
  "outras",
] as const;

export const carreiraIdSchema = z.enum(CARREIRA_IDS);

/** Date-only (yyyy-mm-dd) or full ISO 8601 datetime with offset. */
export const dateOrDatetimeSchema = z.union([
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  z.iso.datetime({ offset: true }),
]);

export const esferaSchema = z.enum(["federal", "estadual", "municipal"]);
export const editalStatusSchema = z.enum(["aberto", "encerrado", "previsto", "suspenso"]);
export const classificadoPorSchema = z.enum(["regra", "headless", "manual"]);

export const cargoSchema = z.object({
  nome: z.string().min(1).max(200),
  carreiraId: carreiraIdSchema,
  escolaridade: z.string().min(1).max(100),
  remuneracao: z.number().nonnegative().optional(),
});

export const editalSchema = z.object({
  id: z.string().min(1).max(100),
  fonte: z.string().min(1).max(100),
  urlOriginal: z.url().refine((u) => u.startsWith("https://"), "https only"),
  orgao: z.string().min(1).max(200),
  esfera: esferaSchema,
  uf: z.string().regex(/^[A-Z]{2}$/),
  municipio: z.string().min(1).max(100).optional(),
  titulo: z.string().min(1).max(300),
  banca: z.string().min(1).max(100).optional(),
  publicadoEm: dateOrDatetimeSchema,
  inscricoesAte: dateOrDatetimeSchema.optional(),
  vagas: z.number().int().nonnegative().optional(),
  cargos: z.array(cargoSchema).max(500),
  carreiras: z.array(carreiraIdSchema).max(CARREIRA_IDS.length),
  status: editalStatusSchema,
  classificadoPor: classificadoPorSchema,
  coletadoEm: z.iso.datetime({ offset: true }),
  // Optional identity fields used by dedupe (see dedupe.ts).
  numeroEdital: z.string().min(1).max(50).optional(),
  anoEdital: z.number().int().min(1990).max(2100).optional(),
  inscricoesDe: dateOrDatetimeSchema.optional(),
});

export const sourceStatusSchema = z.object({
  // "ignorado": source intentionally not run (for example headless without a dispatch token).
  status: z.enum(["ok", "erro", "ignorado"]),
  count: z.number().int().nonnegative(),
  erro: z.string().max(300).optional(),
});

export const metaSchema = z.object({
  generatedAt: z.iso.datetime({ offset: true }),
  lastSuccessAt: z.iso.datetime({ offset: true }).nullable(),
  sources: z.record(z.string(), sourceStatusSchema),
  sample: z.boolean(),
  /** Visible notice for sample data; absent for real data. */
  banner: z.string().max(200).optional(),
  counts: z.object({
    total: z.number().int().nonnegative(),
    porCarreira: z.record(z.string(), z.number().int().nonnegative()),
  }),
  outrasRate: z.number().min(0).max(1),
});
