import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editalSchema } from "../../src/core/schema.js";
import type { Edital } from "../../src/core/types.js";
import { EMPTY_FILTERS, applyFilters, buildQuery, careerCounts, facetOptions, facetView, niveisFromTexto, parseQuery, activeCount, type Filters } from "../../web/filters.js";
import { parseEditaisFile } from "../../web/data.js";

const base = {
  fonte: "t",
  esfera: "estadual",
  publicadoEm: "2025-06-10",
  status: "aberto",
  classificadoPor: "regra",
  coletadoEm: "2025-06-10T10:00:00.000Z",
  urlOriginal: "https://www.gov.br/x",
};

function edital(id: string, over: Record<string, unknown>): Edital {
  return editalSchema.parse({
    ...base,
    id,
    orgao: "Orgao",
    uf: "SP",
    titulo: "T",
    cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior" }],
    carreiras: ["administrativa"],
    ...over,
  });
}

const confirmed = <T>(valor: T) => ({ valor, confianca: 0.95, status: "confirmado" as const });
const unconfirmed = <T>(valor: T) => ({ valor, confianca: 0.5, status: "nao_confirmado" as const });

const a = edital("a", { orgao: "Prefeitura de São Paulo", uf: "SP", municipio: "São Paulo", cargos: [{ nome: "Analista de Sistemas", carreiraId: "tecnologia-informacao", escolaridade: "Ensino Superior" }], carreiras: ["tecnologia-informacao"] });
const b = edital("b", {
  orgao: "Tribunal Exemplo",
  uf: "DF",
  esfera: "federal",
  cargos: [{ nome: "Técnico Judiciário", carreiraId: "juridica", escolaridade: "Nível Médio" }],
  carreiras: ["juridica"],
  extracao: { cidades: confirmed(["Brasília", "Taguatinga"]), cargos: [{ nome: "Analista Judiciário", nivel: confirmed("superior") }] },
});
const c = edital("c", {
  orgao: "Câmara de Niterói",
  uf: "RJ",
  esfera: "municipal",
  municipio: "Niterói",
  cargos: [{ nome: "Professor", carreiraId: "educacao-magisterio", escolaridade: "Licenciatura", nivel: "superior" }],
  carreiras: ["educacao-magisterio"],
  extracao: { cidades: unconfirmed(["Cidade Inventada"]), cargos: [{ nome: "Agente", nivel: unconfirmed("fundamental") }] },
});
const all = [a, b, c];
const ids = (l: Edital[]) => l.map((e) => e.id);
const F = (over: Partial<Filters>): Filters => ({ ...EMPTY_FILTERS, ...over });

describe("niveisFromTexto", () => {
  it("reads explicit words only, accent and case insensitive", () => {
    expect(niveisFromTexto("Ensino Médio")).toEqual(["medio"]);
    expect(niveisFromTexto("NIVEL SUPERIOR")).toEqual(["superior"]);
    expect(niveisFromTexto("Médio técnico")).toEqual(["medio", "tecnico"]);
    expect(niveisFromTexto("Ensino fundamental")).toEqual(["fundamental"]);
    expect(niveisFromTexto("Licenciatura")).toEqual([]);
  });
});

describe("filters, one by one", () => {
  it("cargo: every word must appear in a cargo name, ignoring accents and case, extraction names included", () => {
    expect(ids(applyFilters(all, F({ cargo: "ANALISTA" })))).toEqual(["a", "b"]);
    expect(ids(applyFilters(all, F({ cargo: "tecnico judiciario" })))).toEqual(["b"]);
    expect(ids(applyFilters(all, F({ cargo: "analista sistemas" })))).toEqual(["a"]);
    expect(ids(applyFilters(all, F({ cargo: "zzz" })))).toEqual([]);
  });
  it("nivel: legacy cargo.nivel, text of escolaridade and confirmed extraction; OR inside the list", () => {
    expect(ids(applyFilters(all, F({ niveis: ["superior"] })))).toEqual(["a", "b", "c"]);
    expect(ids(applyFilters(all, F({ niveis: ["medio"] })))).toEqual(["b"]);
    expect(ids(applyFilters(all, F({ niveis: ["medio", "superior"] })))).toEqual(["a", "b", "c"]);
  });
  it("an unconfirmed extraction never feeds a filter (nivel fundamental, cidade inventada)", () => {
    expect(ids(applyFilters(all, F({ niveis: ["fundamental"] })))).toEqual([]);
    expect(ids(applyFilters(all, F({ cidade: "Cidade Inventada" })))).toEqual([]);
    expect(facetView(c).cidades.has("cidade inventada")).toBe(false);
  });
  it("escolaridade, cidade and orgao match ignoring accents and case", () => {
    expect(ids(applyFilters(all, F({ escolaridade: "nivel medio" })))).toEqual(["b"]);
    expect(ids(applyFilters(all, F({ cidade: "brasilia" })))).toEqual(["b"]);
    expect(ids(applyFilters(all, F({ cidade: "NITEROI" })))).toEqual(["c"]);
    expect(ids(applyFilters(all, F({ orgao: "camara de niteroi" })))).toEqual(["c"]);
  });
  it("estado and esfera", () => {
    expect(ids(applyFilters(all, F({ uf: "DF" })))).toEqual(["b"]);
    expect(ids(applyFilters(all, F({ esfera: "municipal" })))).toEqual(["c"]);
  });
});

describe("filters combined: AND across types, OR inside one", () => {
  it("nivel superior + estado + orgao + cargo", () => {
    const f = F({ niveis: ["superior"], uf: "DF", orgao: "Tribunal Exemplo", cargo: "judiciario" });
    expect(ids(applyFilters(all, f))).toEqual(["b"]);
    expect(ids(applyFilters(all, { ...f, uf: "SP" }))).toEqual([]);
  });
  it("carreira OR inside, AND with the rest", () => {
    expect(ids(applyFilters(all, F({ carreiras: ["juridica", "educacao-magisterio"] })))).toEqual(["b", "c"]);
    expect(ids(applyFilters(all, F({ carreiras: ["juridica", "educacao-magisterio"], esfera: "federal" })))).toEqual(["b"]);
  });
  it("empty filters return everything", () => {
    expect(applyFilters(all, EMPTY_FILTERS)).toHaveLength(3);
  });
});

describe("counts", () => {
  it("each option counts under the OTHER filters, ignoring its own selection", () => {
    const f = F({ niveis: ["medio"], uf: "DF" });
    const niveis = Object.fromEntries(facetOptions(all, f, "nivel").map((o) => [o.key, o.count]));
    // nivel ignores its own selection: under uf=DF only b is in scope, and b has both medio and superior.
    expect(niveis).toMatchObject({ medio: 1, superior: 1 });
    const ufs = Object.fromEntries(facetOptions(all, f, "uf").map((o) => [o.key, o.count]));
    // uf ignores its own selection: under nivel=medio only b matches.
    expect(ufs).toEqual({ DF: 1, RJ: 0, SP: 0 });
    expect(careerCounts(all, F({ uf: "SP" }))).toEqual({ "tecnologia-informacao": 1 });
  });
  it("cidade only lists cities of the selected state and keeps a selected unknown city with count 0", () => {
    expect(facetOptions(all, F({ uf: "DF" }), "cidade").map((o) => o.value)).toEqual(["Brasília", "Taguatinga"]);
    expect(facetOptions(all, EMPTY_FILTERS, "cidade").map((o) => o.value)).toEqual(["Brasília", "Niterói", "São Paulo", "Taguatinga"]);
    const kept = facetOptions(all, F({ cidade: "Atlantida" }), "cidade").find((o) => o.value === "Atlantida");
    expect(kept?.count).toBe(0);
  });
  it("orgao and escolaridade options carry counts and sort in pt-BR order", () => {
    const orgaos = facetOptions(all, EMPTY_FILTERS, "orgao");
    expect(orgaos.map((o) => o.value)).toEqual(["Câmara de Niterói", "Prefeitura de São Paulo", "Tribunal Exemplo"]);
    expect(orgaos.every((o) => o.count === 1)).toBe(true);
  });
  it("activeCount counts every selected value", () => {
    expect(activeCount(EMPTY_FILTERS)).toBe(0);
    expect(activeCount(F({ carreiras: ["saude", "juridica"], niveis: ["medio"], uf: "SP", cargo: "x", orgao: "y" }))).toBe(6);
  });
});

describe("URL state", () => {
  it("round trips every filter", () => {
    const f = F({ carreiras: ["saude", "juridica"], uf: "SP", esfera: "federal", cargo: "analista de sistemas", niveis: ["medio", "superior"], escolaridade: "Ensino médio", cidade: "São Paulo", orgao: "Tribunal & Cia" });
    const q = buildQuery(f);
    expect(q).toBe("?carreira=saude,juridica&uf=SP&esfera=federal&cargo=analista%20de%20sistemas&nivel=medio,superior&escolaridade=Ensino%20m%C3%A9dio&cidade=S%C3%A3o%20Paulo&orgao=Tribunal%20%26%20Cia");
    expect(parseQuery(q)).toEqual(f);
    expect(buildQuery(EMPTY_FILTERS)).toBe("");
  });
  it("keeps the previous query format for the original three filters", () => {
    expect(buildQuery(F({ carreiras: ["saude", "juridica"], uf: "SP" }))).toBe("?carreira=saude,juridica&uf=SP");
  });
  it("ignores invalid and hostile values safely", () => {
    const f = parseQuery("?nivel=nope,medio,medio,outro&uf=zz9&esfera=x&cargo=%00%1f&cidade=%25&orgao=" + encodeURIComponent("a".repeat(500)) + "&escolaridade=%E0%A4%A");
    expect(f.niveis).toEqual(["medio"]);
    expect(f.uf).toBe("");
    expect(f.esfera).toBe("");
    expect(f.cargo).toBe("");
    expect(f.cidade).toBe("");
    expect(f.orgao).toHaveLength(120);
    expect(() => parseQuery("?cargo=%")).not.toThrow();
  });
  it("markup in a value stays plain text and round trips encoded", () => {
    const f = parseQuery("?cargo=" + encodeURIComponent("<img src=x onerror=alert(1)>"));
    expect(f.cargo).toBe("<img src=x onerror=alert(1)>");
    expect(buildQuery(f)).not.toContain("<");
    expect(applyFilters(all, f)).toEqual([]);
  });
  it("a value with no letters or digits is dropped, so '-' cannot silently match everything or nothing", () => {
    expect(parseQuery("?cargo=--&orgao=%20%20").cargo).toBe("");
    expect(parseQuery("?orgao=%20%20").orgao).toBe("");
  });
});

describe("old data without extraction", () => {
  const fixture = JSON.parse(readFileSync(new URL("../fixtures/previous/editais-current-format.json", import.meta.url), "utf8"));
  const { editais } = parseEditaisFile(fixture);

  it("filters by nivel from the escolaridade text and by cargo, without error", () => {
    expect(editais.length).toBe(fixture.editais.length);
    const medio = applyFilters(editais, F({ niveis: ["medio"] }));
    expect(medio.length).toBeGreaterThan(0);
    expect(medio.length).toBeLessThanOrEqual(editais.length);
    expect(applyFilters(editais, F({ cargo: "analista" })).length).toBeGreaterThan(0);
    for (const o of ["orgao", "escolaridade", "cidade", "uf", "nivel", "carreira"] as const) expect(() => facetOptions(editais, EMPTY_FILTERS, o)).not.toThrow();
  });
});
