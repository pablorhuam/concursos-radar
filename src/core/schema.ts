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

export const NIVEIS = ["fundamental", "medio", "tecnico", "superior", "outro"] as const;
export const nivelSchema = z.enum(NIVEIS);

export const cargoSchema = z.object({
  nome: z.string().min(1).max(200),
  carreiraId: carreiraIdSchema,
  escolaridade: z.string().min(1).max(100),
  remuneracao: z.number().nonnegative().optional(),
  /** Optional education level, set from a confirmed extraction. Old data has no `nivel`. */
  nivel: nivelSchema.optional(),
});

export const UFS = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI",
  "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

export const campoStatusSchema = z.enum(["confirmado", "nao_confirmado"]);

export const origemSchema = z.enum(["edital", "busca"]);

/** One extracted field: value, confidence, validation status and the source quote. All of it is optional on the edital. */
function campo<T extends z.ZodType>(valor: T) {
  return z.object({
    valor,
    confianca: z.number().min(0).max(1),
    status: campoStatusSchema,
    trecho: z.string().max(300).optional(),
    pagina: z.number().int().positive().max(10_000).optional(),
    /** Where the value came from. Absent means "edital" (data written before the web search fallback). */
    origem: origemSchema.optional(),
    /** Page the value was read from when origem is "busca". */
    fonteUrl: z.url().max(500).refine((u) => u.startsWith("https://"), "https only").optional(),
  });
}

const dayOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reais = z.number().nonnegative().max(10_000_000);

export const extracaoSchema = z.object({
  inscricoesDe: campo(dateOrDatetimeSchema).optional(),
  inscricoesAte: campo(dateOrDatetimeSchema).optional(),
  /** One date, or a period when the exam spans several days. */
  dataProva: campo(z.union([dayOnly, z.object({ de: dayOnly, ate: dayOnly })])).optional(),
  taxaInscricao: campo(
    z.object({
      min: reais,
      max: reais,
      porNivel: z.array(z.object({ nivel: nivelSchema, valor: reais })).max(5).optional(),
    }),
  ).optional(),
  isencaoDe: campo(dateOrDatetimeSchema).optional(),
  isencaoAte: campo(dateOrDatetimeSchema).optional(),
  remuneracao: campo(z.object({ min: reais, max: reais })).optional(),
  orgao: campo(z.string().min(1).max(200)).optional(),
  uf: campo(z.enum(UFS)).optional(),
  cidades: campo(z.array(z.string().min(1).max(100)).min(1).max(20)).optional(),
  cargos: z
    .array(z.object({ nome: z.string().min(1).max(200), nivel: campo(nivelSchema) }))
    .max(100)
    .optional(),
});

export const extracaoStatusSchema = z.enum(["ok", "parcial", "nao_extraido", "pendente"]);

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
  // Extraction from the official edital document (see extraction.ts). Every field is optional so
  // published data from before this feature keeps parsing. Legacy top-level fields stay the compatibility
  // source: readers use `extracao` first, then the legacy field.
  extracao: extracaoSchema.optional(),
  extracaoStatus: extracaoStatusSchema.optional(),
  extraidoEm: z.iso.datetime({ offset: true }).optional(),
  modelo: z.string().min(1).max(60).optional(),
  /** Extraction attempts so far (retry budget is 3). */
  extracaoTentativas: z.number().int().min(0).max(100).optional(),
  /** Web search attempts so far for the missing fields (budget is 3). */
  buscaTentativas: z.number().int().min(0).max(3).optional(),
  buscaEm: z.iso.datetime({ offset: true }).optional(),
  /** Why the document could not be read or extracted (robots, sem_texto, ...). Short code, never model prose. */
  extracaoMotivo: z.string().max(60).optional(),
});

export const sourceStatusSchema = z.object({
  // "ignorado": source intentionally not run (for example headless without a dispatch token).
  status: z.enum(["ok", "erro", "ignorado"]),
  count: z.number().int().nonnegative(),
  erro: z.string().max(300).optional(),
  /** When the source last reported (headless ingest). Optional: meta.json written before this field stays valid. */
  reportedAt: z.iso.datetime({ offset: true }).optional(),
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
