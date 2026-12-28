import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editalSchema } from "../../src/core/schema.js";
import type { Edital } from "../../src/core/types.js";
import { camposDoEdital, formatBRL, formatDate, formatMoneyRange, formatRange } from "../../web/campos.js";
import { parseEditaisFile } from "../../web/data.js";

const ok = <T>(valor: T) => ({ valor, confianca: 0.95, status: "confirmado" as const });
const nc = <T>(valor: T) => ({ valor, confianca: 0.5, status: "nao_confirmado" as const });

function edital(over: Record<string, unknown> = {}): Edital {
  return editalSchema.parse({
    id: "x",
    fonte: "t",
    urlOriginal: "https://www.gov.br/x",
    orgao: "Orgao",
    esfera: "federal",
    uf: "DF",
    titulo: "T",
    publicadoEm: "2025-06-10",
    cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior" }],
    carreiras: ["administrativa"],
    status: "aberto",
    classificadoPor: "regra",
    coletadoEm: "2025-06-10T10:00:00.000Z",
    ...over,
  });
}

const field = (e: Edital, id: string) => camposDoEdital(e).campos.find((c) => c.id === id)!;

describe("formatting", () => {
  it("R$ in pt-BR with thousands, cents, zero and a plain space", () => {
    expect(formatBRL(0)).toBe("R$ 0,00");
    expect(formatBRL(70)).toBe("R$ 70,00");
    expect(formatBRL(1234.5)).toBe("R$ 1.234,50");
    expect(formatBRL(4500)).toBe("R$ 4.500,00");
    expect(formatBRL(10_000_000)).toBe("R$ 10.000.000,00");
    expect(formatBRL(0.01)).toBe("R$ 0,01");
    expect(formatBRL(null)).toBeNull();
    expect(formatBRL(undefined)).toBeNull();
    expect(formatBRL(Number.NaN)).toBeNull();
    expect(formatBRL(70)).not.toMatch(/\u00a0/);
  });
  it("dates as dd/mm/aaaa in Brasilia time, null for junk", () => {
    expect(formatDate("2025-07-05")).toBe("05/07/2025");
    // 01:30 UTC on the 6th is still the 5th in Brasilia.
    expect(formatDate("2025-07-06T01:30:00Z")).toBe("05/07/2025");
    expect(formatDate("lixo")).toBeNull();
    expect(formatDate(undefined)).toBeNull();
    expect(formatDate("")).toBeNull();
  });
  it("ranges", () => {
    expect(formatRange("01/07/2025", "31/07/2025")).toBe("De 01/07/2025 a 31/07/2025");
    expect(formatRange(null, "31/07/2025")).toBe("Até 31/07/2025");
    expect(formatRange("01/07/2025", null)).toBe("A partir de 01/07/2025");
    expect(formatRange("01/07/2025", "01/07/2025")).toBe("01/07/2025");
    expect(formatRange(null, null)).toBeNull();
    expect(formatMoneyRange(70, 130)).toBe("R$ 70,00 a R$ 130,00");
    expect(formatMoneyRange(60, 60)).toBe("R$ 60,00");
    expect(formatMoneyRange(0, 0)).toBe("R$ 0,00");
  });
});

describe("the five fields", () => {
  const full = edital({
    extracaoStatus: "ok",
    extracao: {
      inscricoesDe: ok("2025-07-01"),
      inscricoesAte: ok("2025-07-31"),
      dataProva: ok("2025-09-14"),
      taxaInscricao: ok({ min: 70, max: 130 }),
      isencaoDe: ok("2025-07-01"),
      isencaoAte: ok("2025-07-05"),
      remuneracao: ok({ min: 4500, max: 12000.5 }),
    },
  });

  it("a fully extracted edital shows all five with pt-BR formatting and the AI note", () => {
    const v = camposDoEdital(full);
    expect(v.campos.map((c) => [c.rotulo, c.estado, c.linhas])).toEqual([
      ["Inscrições", "confirmado", ["De 01/07/2025 a 31/07/2025"]],
      ["Prova", "confirmado", ["14/09/2025"]],
      ["Taxa de inscrição", "confirmado", ["R$ 70,00 a R$ 130,00"]],
      ["Isenção da taxa", "confirmado", ["De 01/07/2025 a 05/07/2025"]],
      ["Remuneração", "confirmado", ["R$ 4.500,00 a R$ 12.000,50"]],
    ]);
    expect(v.porIA).toBe(true);
    expect(v.precisaConferir).toBe(false);
    expect(v.pendente).toBe(false);
  });
  it("exam period and fee per level", () => {
    const e = edital({
      extracao: {
        dataProva: ok({ de: "2025-09-14", ate: "2025-09-15" }),
        taxaInscricao: ok({ min: 60, max: 120, porNivel: [{ nivel: "medio", valor: 60 }, { nivel: "superior", valor: 120 }] }),
      },
    });
    expect(field(e, "prova").linhas).toEqual(["14/09/2025 a 15/09/2025"]);
    expect(field(e, "taxa").linhas).toEqual(["Médio: R$ 60,00", "Superior: R$ 120,00"]);
  });
  it("a fee of zero is a value, not a missing field", () => {
    const e = edital({ extracao: { taxaInscricao: ok({ min: 0, max: 0 }) } });
    expect(field(e, "taxa")).toMatchObject({ estado: "confirmado", linhas: ["R$ 0,00"] });
  });
  it("nao_confirmado keeps the value but marks it, and asks to check the edital", () => {
    const e = edital({ extracao: { taxaInscricao: nc({ min: 60, max: 60 }), remuneracao: nc({ min: 3000, max: 4000 }) } });
    expect(field(e, "taxa")).toMatchObject({ estado: "nao_confirmado", linhas: ["R$ 60,00"] });
    expect(field(e, "remuneracao")).toMatchObject({ estado: "nao_confirmado", linhas: ["R$ 3.000,00 a R$ 4.000,00"] });
    expect(camposDoEdital(e).precisaConferir).toBe(true);
  });
  it("absent fields stay absent: nothing is invented", () => {
    const v = camposDoEdital(edital());
    expect(v.campos.every((c) => c.estado === "ausente" && c.linhas.length === 0)).toBe(true);
    expect(v.porIA).toBe(false);
    expect(v.precisaConferir).toBe(true);
  });
  it("pendente is reported so the UI can say the extraction is running", () => {
    expect(camposDoEdital(edital({ extracaoStatus: "pendente" })).pendente).toBe(true);
  });
});

describe("precedence between extraction and legacy fields", () => {
  it("legacy inscricoesAte is shown as confirmed when there is no extraction", () => {
    const e = edital({ inscricoesAte: "2025-07-31" });
    expect(field(e, "inscricoes")).toMatchObject({ estado: "confirmado", linhas: ["Até 31/07/2025"] });
    expect(camposDoEdital(e).porIA).toBe(false);
  });
  it("legacy remuneracao across cargos becomes a range", () => {
    const e = edital({
      cargos: [
        { nome: "A", carreiraId: "administrativa", escolaridade: "Superior", remuneracao: 5000 },
        { nome: "B", carreiraId: "administrativa", escolaridade: "Medio", remuneracao: 3000.25 },
        { nome: "C", carreiraId: "administrativa", escolaridade: "Medio" },
      ],
    });
    expect(field(e, "remuneracao").linhas).toEqual(["R$ 3.000,25 a R$ 5.000,00"]);
  });
  it("a confirmed extraction beats the legacy value", () => {
    const e = edital({ inscricoesAte: "2025-07-31", extracao: { inscricoesAte: ok("2025-08-15") } });
    expect(field(e, "inscricoes").linhas).toEqual(["Até 15/08/2025"]);
  });
  it("an unconfirmed extraction never replaces a legacy value", () => {
    const e = edital({ inscricoesAte: "2025-07-31", extracao: { inscricoesAte: nc("2025-08-15") } });
    expect(field(e, "inscricoes")).toMatchObject({ estado: "confirmado", linhas: ["Até 31/07/2025"] });
  });
  it("one confirmed and one unconfirmed date make the whole row unconfirmed", () => {
    const e = edital({ extracao: { inscricoesDe: ok("2025-07-01"), inscricoesAte: nc("2025-07-31") } });
    expect(field(e, "inscricoes")).toMatchObject({ estado: "nao_confirmado", linhas: ["De 01/07/2025 a 31/07/2025"] });
  });
});

describe("old data published before extraction existed", () => {
  const fixture = JSON.parse(readFileSync(new URL("../fixtures/previous/editais-current-format.json", import.meta.url), "utf8"));
  it("renders five rows for every item without throwing; only values the source reported are shown", () => {
    const { editais } = parseEditaisFile(fixture);
    for (const e of editais) {
      const v = camposDoEdital(e);
      expect(v.campos).toHaveLength(5);
      for (const c of v.campos) if (c.id !== "inscricoes" && c.id !== "remuneracao") expect(c.estado).toBe("ausente");
      expect(v.porIA).toBe(false);
    }
  });
});

describe("origem busca vs edital (FEAT-003)", () => {
  const FONTE = "https://www.fonte-fixture.example/concursos/edital-123?x=1";
  const busca = <T,>(valor: T, over: Record<string, unknown> = {}) => ({ valor, confianca: 0.9, status: "confirmado" as const, origem: "busca" as const, fonteUrl: FONTE, trecho: "trecho ficticio", ...over });

  it("a busca field exposes origem and the source (url + host only)", () => {
    const e = edital({ extracao: { taxaInscricao: busca({ min: 80, max: 80 }) } });
    const c = field(e, "taxa");
    expect(c.origem).toBe("busca");
    expect(c.fonte).toEqual({ url: FONTE, dominio: "www.fonte-fixture.example" });
    expect(c.linhas).toEqual(["R$ 80,00"]);
    expect(camposDoEdital(e).porIA).toBe(true);
    expect(camposDoEdital(e).precisaConferir).toBe(true);
  });
  it("a nao_confirmado busca field keeps origem busca and the unconfirmed state", () => {
    const e = edital({ extracao: { remuneracao: busca({ min: 3000, max: 4000 }, { status: "nao_confirmado", confianca: 0.4 }) } });
    expect(field(e, "remuneracao")).toMatchObject({ estado: "nao_confirmado", origem: "busca", fonte: { dominio: "www.fonte-fixture.example" } });
  });
  it("edital-origin fields (explicit or old data without origem) carry no origem and no fonte", () => {
    const e = edital({ extracao: { taxaInscricao: { ...ok({ min: 70, max: 70 }), origem: "edital" }, dataProva: ok("2025-09-14") } });
    for (const id of ["taxa", "prova"]) {
      expect(field(e, id).origem).toBeUndefined();
      expect(field(e, id).fonte).toBeUndefined();
    }
    expect(camposDoEdital(e).precisaConferir).toBe(true); // other fields absent, unrelated to busca
  });
  it("a range with mixed origins is busca when any part is busca", () => {
    const e = edital({ extracao: { inscricoesDe: ok("2025-07-01"), inscricoesAte: busca("2025-07-31") } });
    expect(field(e, "inscricoes")).toMatchObject({ origem: "busca", linhas: ["De 01/07/2025 a 31/07/2025"], fonte: { dominio: "www.fonte-fixture.example" } });
  });
  it("a confirmed edital value wins over a busca value and the field is not labelled busca", () => {
    const e = edital({ extracao: { inscricoesAte: ok("2025-08-15") } });
    expect(field(e, "inscricoes").origem).toBeUndefined();
  });
  it("a legacy value is never labelled busca, even next to a busca extraction", () => {
    const e = edital({ inscricoesAte: "2025-07-31", extracao: { inscricoesAte: busca("2025-08-15", { status: "nao_confirmado" }) } });
    expect(field(e, "inscricoes")).toMatchObject({ estado: "confirmado", linhas: ["Até 31/07/2025"] });
    expect(field(e, "inscricoes").origem).toBeUndefined();
  });
  it("a field without a source stays absent", () => {
    expect(field(edital({ extracao: {} }), "taxa")).toMatchObject({ estado: "ausente", linhas: [] });
  });
  it("old data renders exactly as before: no origem, no fonte, same precisaConferir", () => {
    const fixture = JSON.parse(readFileSync(new URL("../fixtures/previous/editais-current-format.json", import.meta.url), "utf8"));
    for (const e of parseEditaisFile(fixture).editais) for (const c of camposDoEdital(e).campos) expect(c).not.toHaveProperty("origem");
  });
});
