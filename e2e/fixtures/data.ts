import { dayKey } from "../../src/core/recency.js";
import { editalSchema, metaSchema } from "../../src/core/schema.js";
import type { CarreiraId, Edital, Meta } from "../../src/core/types.js";

/**
 * Fixture in the REAL published contract: editais.json = {"editais":[Edital]} (Edital as written by the
 * pipeline: date-only or ISO publicadoEm, derived carreiras, classificadoPor) and meta.json = Meta.
 * Dates are relative to "now" so the 30-day rule keeps working whenever the suite runs.
 */
const DAY = 86_400_000;

export function day(now: Date, offset: number): string {
  return dayKey(new Date(now.getTime() + offset * DAY));
}

interface Spec {
  key: string;
  orgao: string;
  esfera: Edital["esfera"];
  uf: string;
  municipio?: string;
  titulo: string;
  banca?: string;
  pub: number;
  /** ISO datetime instead of date-only, to cover both real shapes. */
  pubIso?: boolean;
  ate?: number;
  vagas?: number;
  carreiras: CarreiraId[];
  /** Legacy cargo.escolaridade per carreira (same order). Default "Superior". */
  escolaridade?: string[];
  /** Extraction state the page must handle. Absent = published before extraction existed (old format). */
  extra?: "completo" | "parcial" | "nao_confirmado" | "nao_extraido";
}

const campo = <T,>(valor: T, confianca: number, trecho: string, confirmado = true) => ({
  valor,
  confianca,
  status: confirmado ? ("confirmado" as const) : ("nao_confirmado" as const),
  trecho,
  pagina: 2,
});

/** Extraction fields in the published shape, dates relative to "now". Quotes are fictional fixture text. */
function extraFor(kind: NonNullable<Spec["extra"]>, now: Date, s: Spec): Partial<Edital> {
  const at = new Date(Date.UTC(2025, 0, 1)).toISOString();
  const meta = { extraidoEm: at, modelo: "fixture" };
  if (kind === "completo") {
    return {
      ...meta,
      extracaoStatus: "ok",
      extracaoTentativas: 1,
      extracao: {
        inscricoesDe: campo(day(now, s.pub), 0.97, "Inscricoes a partir do primeiro dia"),
        inscricoesAte: campo(day(now, s.ate ?? 10), 0.97, "Inscricoes ate o ultimo dia"),
        dataProva: campo(day(now, 60), 0.95, "Prova objetiva em data fixada"),
        taxaInscricao: campo({ min: 70, max: 130 }, 0.96, "Taxa de inscricao de R$ 70,00 a R$ 130,00"),
        isencaoDe: campo(day(now, s.pub), 0.92, "Pedido de isencao a partir do primeiro dia"),
        isencaoAte: campo(day(now, 3), 0.92, "Pedido de isencao ate o terceiro dia"),
        remuneracao: campo({ min: 4500, max: 12000 }, 0.94, "Remuneracao de R$ 4.500,00 a R$ 12.000,00"),
        cidades: campo(s.municipio ? [s.municipio] : ["Brasilia", "Taguatinga"], 0.9, "Local de trabalho"),
        cargos: s.carreiras.map((c, i) => ({ nome: `Cargo ${c}`, nivel: campo(i % 2 === 0 ? ("superior" as const) : ("medio" as const), 0.95, "Escolaridade exigida") })),
      },
    };
  }
  if (kind === "parcial") {
    return { ...meta, extracaoStatus: "parcial", extracaoTentativas: 1, extracao: { inscricoesAte: campo(day(now, s.ate ?? 10), 0.9, "Inscricoes ate o ultimo dia"), dataProva: campo(day(now, 50), 0.88, "Prova em data fixada") } };
  }
  if (kind === "nao_confirmado") {
    return { ...meta, extracaoStatus: "parcial", extracaoTentativas: 2, extracao: { taxaInscricao: campo({ min: 60, max: 60 }, 0.6, "Taxa de inscricao R$ 60,00", false), remuneracao: campo({ min: 3000, max: 4000 }, 0.7, "Remuneracao a partir de R$ 3.000,00", false) } };
  }
  return { extracaoStatus: "nao_extraido", extracaoTentativas: 3, extracaoMotivo: "sem_texto", extraidoEm: at };
}

const SPECS: Spec[] = [
  { key: "ti-df", orgao: "Agencia Federal de Tecnologia", esfera: "federal", uf: "DF", titulo: "Concurso 01/2025 para analistas", banca: "Cebraspe", pub: -1, pubIso: true, ate: 20, vagas: 40, carreiras: ["tecnologia-informacao", "administrativa"], extra: "completo" },
  { key: "jur-df", orgao: "Tribunal Regional Exemplo", esfera: "federal", uf: "DF", titulo: "Concurso 02/2025 para analistas judiciarios", banca: "FGV", pub: -3, ate: 10, vagas: 25, carreiras: ["juridica"], extra: "parcial" },
  { key: "saude-sp", orgao: "Secretaria de Saude de Sao Paulo", esfera: "estadual", uf: "SP", titulo: "Processo seletivo 03/2025", pub: -10, ate: 2, vagas: 120, carreiras: ["saude"], extra: "nao_confirmado" },
  { key: "pol-mg", orgao: "Policia Civil de Minas Gerais", esfera: "estadual", uf: "MG", titulo: "Concurso 04/2025 delegado e escrivao", banca: "FUMARC", pub: -20, ate: 0, vagas: 1, carreiras: ["juridica", "policial-seguranca"], escolaridade: ["Superior", "Ensino médio"], extra: "nao_extraido" },
  { key: "ti-sp", orgao: "Prodesp Exemplo", esfera: "estadual", uf: "SP", titulo: "Concurso 05/2025 desenvolvedores", pub: -5, carreiras: ["tecnologia-informacao"], escolaridade: ["Nível técnico"] },
  { key: "edu-rj", orgao: "Prefeitura de Niteroi", esfera: "municipal", uf: "RJ", municipio: "Niteroi", titulo: "Concurso 08/2025 professores", banca: "Instituto AOCP", pub: -2, ate: 15, vagas: 300, carreiras: ["educacao-magisterio"], extra: "completo" },
  // Not recent: published 40 days ago. The client must hide it even though it is in the file.
  { key: "velho", orgao: "Orgao Antigo", esfera: "federal", uf: "AC", titulo: "Concurso antigo 06/2025", pub: -40, ate: 5, carreiras: ["outras"] },
  // Inscricoes already closed yesterday.
  { key: "encerrado", orgao: "Orgao Encerrado", esfera: "federal", uf: "AM", titulo: "Concurso encerrado 07/2025", pub: -6, ate: -1, carreiras: ["outras"] },
];

export const VISIBLE_ORGAOS = SPECS.filter((s) => !["velho", "encerrado"].includes(s.key)).map((s) => s.orgao);
export const HIDDEN_ORGAOS = ["Orgao Antigo", "Orgao Encerrado"];

export function makeEditais(now: Date): Edital[] {
  return SPECS.map((s) => {
    const raw = {
      id: `fix-${s.key}`,
      fonte: "fixture",
      urlOriginal: `https://www.gov.br/exemplo/${s.key}`,
      orgao: s.orgao,
      esfera: s.esfera,
      uf: s.uf,
      ...(s.municipio ? { municipio: s.municipio } : {}),
      titulo: s.titulo,
      ...(s.banca ? { banca: s.banca } : {}),
      publicadoEm: s.pubIso ? new Date(now.getTime() + s.pub * DAY).toISOString() : day(now, s.pub),
      ...(s.ate !== undefined ? { inscricoesAte: day(now, s.ate) } : {}),
      ...(s.vagas !== undefined ? { vagas: s.vagas } : {}),
      cargos: s.carreiras.map((c, i) => ({ nome: `Cargo ${c}`, carreiraId: c, escolaridade: s.escolaridade?.[i] ?? "Superior" })),
      carreiras: s.carreiras,
      status: "aberto",
      classificadoPor: "regra",
      coletadoEm: now.toISOString(),
      ...(s.extra ? extraFor(s.extra, now, s) : {}),
    };
    return editalSchema.parse(raw);
  });
}

export function makeMeta(now: Date, over: Partial<Meta> = {}): Meta {
  const editais = makeEditais(now);
  const porCarreira: Record<string, number> = {};
  for (const e of editais) for (const c of e.carreiras) porCarreira[c] = (porCarreira[c] ?? 0) + 1;
  return metaSchema.parse({
    generatedAt: now.toISOString(),
    lastSuccessAt: new Date(now.getTime() - 30 * 60_000).toISOString(),
    sources: { headless: { status: "ok", count: editais.length } },
    sample: false,
    counts: { total: editais.length, porCarreira },
    outrasRate: 0.1,
    ...over,
  });
}

/** Host of the FAKE search source used by the busca fixture. Not a real site. */
export const BUSCA_FONTE_URL = "https://www.fonte-busca-fixture.example/noticias/concurso-prodesp";
export const BUSCA_FONTE_DOMINIO = "www.fonte-busca-fixture.example";

/**
 * Same editais as makeEditais, but "Prodesp Exemplo" (ti-sp) carries values found by the web search, in the published
 * shape written by the ingest (origem "busca" + fonteUrl). FIXTURE ONLY: every value below is invented for the test and
 * is NOT search output. inscricoesAte is confirmado (via busca), taxa is nao_confirmado (via busca), the other fields
 * have no source and stay absent. Every other edital is untouched (edital origin or legacy).
 */
export function makeEditaisComBusca(now: Date): Edital[] {
  return makeEditais(now).map((e) => {
    if (e.orgao !== "Prodesp Exemplo") return e;
    const at = new Date(Date.UTC(2025, 0, 1)).toISOString();
    const busca = <T,>(valor: T, confianca: number, status: "confirmado" | "nao_confirmado") => ({
      valor,
      confianca,
      status,
      trecho: "Texto ficticio de fixture da busca",
      origem: "busca" as const,
      fonteUrl: BUSCA_FONTE_URL,
    });
    return editalSchema.parse({
      ...e,
      extracaoStatus: "nao_extraido",
      extracaoTentativas: 3,
      extraidoEm: at,
      buscaTentativas: 1,
      buscaEm: at,
      extracao: {
        inscricoesAte: busca(day(now, 12), 0.9, "confirmado"),
        taxaInscricao: busca({ min: 88, max: 88 }, 0.5, "nao_confirmado"),
      },
    });
  });
}
