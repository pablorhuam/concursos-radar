import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { classifyEdital } from "../src/core/classify.js";
import { editalId } from "../src/core/dedupe.js";
import { UFS, editalSchema, metaSchema } from "../src/core/schema.js";
import type { Edital, Extracao, Meta } from "../src/core/types.js";
import { buildMeta, type PublishDecision } from "../src/core/publish.js";

export const SAMPLE_BANNER = "DADOS DE AMOSTRA: os itens abaixo são fictícios e não representam editais reais.";

interface SampleSpec {
  orgao: string;
  esfera: Edital["esfera"];
  uf: string;
  cargos: [string, string][];
  vagas: number;
  banca?: string;
  municipio?: string;
}

const SPECS: SampleSpec[] = [
  { orgao: "Orgao Federal de Exemplo", esfera: "federal", uf: "DF", cargos: [["Analista Administrativo", "Superior"], ["Tecnico Administrativo", "Medio"]], vagas: 40 },
  { orgao: "Tribunal de Exemplo", esfera: "federal", uf: "DF", cargos: [["Analista Judiciario", "Superior"], ["Tecnico Judiciario", "Medio"]], vagas: 25 },
  { orgao: "Secretaria de Saude de Exemplo", esfera: "estadual", uf: "SP", cargos: [["Enfermeiro", "Superior"], ["Tecnico de Enfermagem", "Medio"]], vagas: 120 },
  { orgao: "Policia Civil de Exemplo", esfera: "estadual", uf: "MG", cargos: [["Delegado de Policia", "Superior"], ["Agente de Policia", "Superior"]], vagas: 80 },
  { orgao: "Secretaria da Fazenda de Exemplo", esfera: "estadual", uf: "RS", cargos: [["Auditor Fiscal da Receita Estadual", "Superior"]], vagas: 30 },
  { orgao: "Instituto Federal de Exemplo", esfera: "federal", uf: "BA", cargos: [["Professor de Ensino Basico, Tecnico e Tecnologico", "Superior"]], vagas: 60 },
  { orgao: "Agencia de Tecnologia de Exemplo", esfera: "estadual", uf: "PR", cargos: [["Analista de Tecnologia da Informacao", "Superior"], ["Desenvolvedor de Sistemas", "Superior"]], vagas: 35 },
  { orgao: "Departamento de Obras de Exemplo", esfera: "estadual", uf: "PE", cargos: [["Engenheiro Civil", "Superior"], ["Arquiteto", "Superior"]], vagas: 15 },
  { orgao: "Prefeitura de Campinas de Exemplo", esfera: "municipal", uf: "SP", municipio: "Campinas", cargos: [["Agente Administrativo", "Fundamental"], ["Guarda Civil Municipal", "Medio"], ["Enfermeiro", "Superior"]], vagas: 90 },
  { orgao: "Prefeitura de Joinville de Exemplo", esfera: "municipal", uf: "SC", municipio: "Joinville", cargos: [["Tecnico de Informatica", "Tecnico"], ["Professor de Educacao Infantil", "Superior"]], vagas: 45 },
  { orgao: "Camara Municipal de Recife de Exemplo", esfera: "municipal", uf: "PE", municipio: "Recife", cargos: [["Assistente Legislativo", "Medio"], ["Procurador Legislativo", "Superior"]], vagas: 12 },
  { orgao: "Prefeitura de Goiania de Exemplo", esfera: "municipal", uf: "GO", municipio: "Goiania", cargos: [["Auxiliar de Servicos Gerais", "Fundamental"], ["Tecnico de Enfermagem", "Tecnico"]], vagas: 70 },
];

const NIVEIS_SAMPLE: Record<string, "fundamental" | "medio" | "tecnico" | "superior"> = {
  fundamental: "fundamental", medio: "medio", tecnico: "tecnico", superior: "superior",
};

type Quote = { trecho: string; pagina: number };
const campo = <T,>(valor: T, confianca: number, q: Quote, confirmado = true) => ({
  valor,
  confianca,
  status: confirmado ? ("confirmado" as const) : ("nao_confirmado" as const),
  trecho: q.trecho,
  pagina: q.pagina,
});

/**
 * Extraction states the UI must handle, by sample index: 0 fully extracted, 1 partial, 2 one unconfirmed field,
 * 3 nothing extracted after 3 attempts, 4 old format (no extraction fields at all). Quotes are fictional.
 */
function sampleExtraction(i: number, e: Edital, day: (n: number) => string): Partial<Edital> {
  const cargos = e.cargos.map((c) => ({ nome: c.nome, nivel: campo(NIVEIS_SAMPLE[c.escolaridade.toLowerCase()] ?? "superior", 0.97, { trecho: `${c.nome}: ${c.escolaridade}`, pagina: 2 }) }));


  if (i === 0) {
    const extracao: Extracao = {
      inscricoesDe: campo(day(-1), 0.98, { trecho: "Inscricoes a partir de 00h do primeiro dia (AMOSTRA)", pagina: 4 }),
      inscricoesAte: campo(day(20), 0.98, { trecho: "ate 23h59 do ultimo dia (AMOSTRA)", pagina: 4 }),
      dataProva: campo(day(60), 0.95, { trecho: "A prova objetiva sera aplicada em data fixada (AMOSTRA)", pagina: 5 }),
      taxaInscricao: campo({ min: 80, max: 120, porNivel: [{ nivel: "medio", valor: 80 }, { nivel: "superior", valor: 120 }] }, 0.96, { trecho: "Taxa de inscricao: R$ 80,00 (medio) e R$ 120,00 (superior) (AMOSTRA)", pagina: 6 }),
      isencaoDe: campo(day(-1), 0.93, { trecho: "Pedido de isencao a partir do primeiro dia (AMOSTRA)", pagina: 6 }),
      isencaoAte: campo(day(5), 0.93, { trecho: "Pedido de isencao ate o quinto dia (AMOSTRA)", pagina: 6 }),
      remuneracao: campo({ min: 5200, max: 9800 }, 0.94, { trecho: "Remuneracao inicial de R$ 5.200,00 a R$ 9.800,00 (AMOSTRA)", pagina: 3 }),
      orgao: campo(e.orgao, 0.99, { trecho: e.orgao, pagina: 1 }),
      uf: campo(e.uf as (typeof UFS)[number], 0.99, { trecho: e.uf, pagina: 1 }),
      cidades: campo(["Brasilia"], 0.9, { trecho: "Local de trabalho: Brasilia (AMOSTRA)", pagina: 3 }),
      cargos,
    };
    return { extracao, extracaoStatus: "ok", extraidoEm: new Date(Date.UTC(2025, 0, 1)).toISOString(), modelo: "amostra", extracaoTentativas: 1 };
  }
  if (i === 1) {
    const extracao: Extracao = {
      inscricoesAte: campo(day(19), 0.9, { trecho: "Inscricoes ate o ultimo dia (AMOSTRA)", pagina: 2 }),
      dataProva: campo(day(55), 0.88, { trecho: "Prova objetiva em data fixada (AMOSTRA)", pagina: 3 }),
      cargos,
    };
    return { extracao, extracaoStatus: "parcial", extraidoEm: new Date(Date.UTC(2025, 0, 1)).toISOString(), modelo: "amostra", extracaoTentativas: 1 };
  }
  if (i === 2) {
    const extracao: Extracao = {
      inscricoesAte: campo(day(18), 0.92, { trecho: "Inscricoes ate o ultimo dia (AMOSTRA)", pagina: 2 }),
      taxaInscricao: campo({ min: 60, max: 60 }, 0.6, { trecho: "Taxa de inscricao R$ 60,00 (AMOSTRA)", pagina: 2 }, false),
      remuneracao: campo({ min: 3100, max: 4200 }, 0.71, { trecho: "Remuneracao a partir de R$ 3.100,00 (AMOSTRA)", pagina: 3 }, false),
    };
    return { extracao, extracaoStatus: "parcial", extraidoEm: new Date(Date.UTC(2025, 0, 1)).toISOString(), modelo: "amostra", extracaoTentativas: 2 };
  }
  if (i === 3) return { extracaoStatus: "nao_extraido", extracaoTentativas: 3, extracaoMotivo: "sem_texto", extraidoEm: new Date(Date.UTC(2025, 0, 1)).toISOString() };
  if (i >= 8) {
    const extracao: Extracao = {
      inscricoesAte: campo(day(14 - (i - 8)), 0.97, { trecho: "Inscricoes ate o ultimo dia (AMOSTRA)", pagina: 2 }),
      taxaInscricao: campo({ min: 45, max: 95 }, 0.95, { trecho: "Taxa de inscricao de R$ 45,00 a R$ 95,00 (AMOSTRA)", pagina: 2 }),
      remuneracao: campo({ min: 1800 + i * 100, max: 6400 }, 0.9, { trecho: "Remuneracao inicial (AMOSTRA)", pagina: 3 }),
      ...(e.municipio ? { cidades: campo([e.municipio], 0.97, { trecho: `Municipio de ${e.municipio} (AMOSTRA)`, pagina: 1 }) } : {}),
      cargos,
    };
    return { extracao, extracaoStatus: "parcial", extraidoEm: new Date(Date.UTC(2025, 0, 1)).toISOString(), modelo: "amostra", extracaoTentativas: 1 };
  }
  return {}; // i 4..7: old format, exactly what the pipeline published before extraction existed
}

/**
 * Build clearly-labelled sample editais.json / meta.json documents. Every title starts with
 * "AMOSTRA:", every link is a root page (no fabricated edital URL), and meta.sample is true.
 */
export function buildSampleData(now: Date): { editais: Edital[]; meta: Meta } {
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const editais = SPECS.map((s, i): Edital => {
    const { edital } = classifyEdital({
      id: "pending",
      fonte: "amostra",
      urlOriginal: "https://www.gov.br/",
      orgao: `${s.orgao} (AMOSTRA)`,
      esfera: s.esfera,
      uf: s.uf,
      ...(s.municipio ? { municipio: s.municipio } : {}),
      titulo: `AMOSTRA: Concurso fictício ${String(i + 1).padStart(2, "0")}/2025`,
      ...(s.banca ? { banca: s.banca } : {}),
      publicadoEm: day(-(1 + ((i * 3) % 24))),
      inscricoesAte: day(20 - i),
      vagas: s.vagas,
      numeroEdital: String(i + 1),
      anoEdital: now.getUTCFullYear(),
      cargos: s.cargos.map(([nome, escolaridade]) => ({ nome, escolaridade })),
      carreiras: [],
      status: "aberto",
      coletadoEm: now.toISOString(),
    } as Parameters<typeof classifyEdital>[0]);
    const withId = { ...edital, id: editalId(edital) };
    return { ...withId, ...sampleExtraction(i, withId, day) };
  });
  for (const e of editais) editalSchema.parse(e);
  const decision: PublishDecision = {
    publish: true,
    reason: "published",
    editais,
    sourceStatus: { amostra: { status: "ok", count: editais.length } },
  };
  const meta = metaSchema.parse({ ...buildMeta(decision, now, null, true), banner: SAMPLE_BANNER });
  return { editais, meta };
}

function main(): void {
  const outDir = resolve(process.argv[2] ?? "dist/sample");
  const { editais, meta } = buildSampleData(new Date());
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "editais.json"), JSON.stringify({ editais }, null, 2));
  writeFileSync(resolve(outDir, "meta.json"), JSON.stringify(meta, null, 2));
  console.log(`sample data written to ${outDir} (${editais.length} items, meta.sample=true)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
