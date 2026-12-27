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
}

const SPECS: Spec[] = [
  { key: "ti-df", orgao: "Agencia Federal de Tecnologia", esfera: "federal", uf: "DF", titulo: "Concurso 01/2025 para analistas", banca: "Cebraspe", pub: -1, pubIso: true, ate: 20, vagas: 40, carreiras: ["tecnologia-informacao", "administrativa"] },
  { key: "jur-df", orgao: "Tribunal Regional Exemplo", esfera: "federal", uf: "DF", titulo: "Concurso 02/2025 para analistas judiciarios", banca: "FGV", pub: -3, ate: 10, vagas: 25, carreiras: ["juridica"] },
  { key: "saude-sp", orgao: "Secretaria de Saude de Sao Paulo", esfera: "estadual", uf: "SP", titulo: "Processo seletivo 03/2025", pub: -10, ate: 2, vagas: 120, carreiras: ["saude"] },
  { key: "pol-mg", orgao: "Policia Civil de Minas Gerais", esfera: "estadual", uf: "MG", titulo: "Concurso 04/2025 delegado e escrivao", banca: "FUMARC", pub: -20, ate: 0, vagas: 1, carreiras: ["juridica", "policial-seguranca"] },
  { key: "ti-sp", orgao: "Prodesp Exemplo", esfera: "estadual", uf: "SP", titulo: "Concurso 05/2025 desenvolvedores", pub: -5, carreiras: ["tecnologia-informacao"] },
  { key: "edu-rj", orgao: "Prefeitura de Niteroi", esfera: "municipal", uf: "RJ", municipio: "Niteroi", titulo: "Concurso 08/2025 professores", banca: "Instituto AOCP", pub: -2, ate: 15, vagas: 300, carreiras: ["educacao-magisterio"] },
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
      cargos: s.carreiras.map((c) => ({ nome: `Cargo ${c}`, carreiraId: c, escolaridade: "Superior" })),
      carreiras: s.carreiras,
      status: "aberto",
      classificadoPor: "regra",
      coletadoEm: now.toISOString(),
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
