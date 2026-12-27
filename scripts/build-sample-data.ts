import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { classifyEdital } from "../src/core/classify.js";
import { editalId } from "../src/core/dedupe.js";
import { editalSchema, metaSchema } from "../src/core/schema.js";
import type { Edital, Meta } from "../src/core/types.js";
import { buildMeta, type PublishDecision } from "../src/core/publish.js";

export const SAMPLE_BANNER = "DADOS DE AMOSTRA: os itens abaixo sao ficticios e nao representam editais reais.";

interface SampleSpec {
  orgao: string;
  esfera: Edital["esfera"];
  uf: string;
  cargos: [string, string][];
  vagas: number;
  banca?: string;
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
];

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
      titulo: `AMOSTRA: Concurso ficticio ${String(i + 1).padStart(2, "0")}/2025`,
      ...(s.banca ? { banca: s.banca } : {}),
      publicadoEm: day(-(i * 3 + 1)),
      inscricoesAte: day(20 - i),
      vagas: s.vagas,
      numeroEdital: String(i + 1),
      anoEdital: now.getUTCFullYear(),
      cargos: s.cargos.map(([nome, escolaridade]) => ({ nome, escolaridade })),
      carreiras: [],
      status: "aberto",
      coletadoEm: now.toISOString(),
    } as Parameters<typeof classifyEdital>[0]);
    return { ...edital, id: editalId(edital) };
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
