import type { Edital } from "../../src/core/types.js";

export function makeEdital(over: Partial<Edital> = {}): Edital {
  return {
    id: "id-1",
    fonte: "dou",
    urlOriginal: "https://www.gov.br/exemplo/edital-1",
    orgao: "Prefeitura de Exemplo",
    esfera: "municipal",
    uf: "SP",
    municipio: "Exemplo",
    titulo: "Concurso Público 01/2025",
    publicadoEm: "2025-06-10",
    cargos: [{ nome: "Assistente Administrativo", carreiraId: "administrativa", escolaridade: "Médio" }],
    carreiras: ["administrativa"],
    status: "aberto",
    classificadoPor: "regra",
    coletadoEm: "2025-06-10T12:00:00Z",
    numeroEdital: "01",
    anoEdital: 2025,
    ...over,
  };
}
