import { describe, expect, it } from "vitest";
import { applySearch, validateSearch } from "../../src/core/search-fields.js";
import { editalSchema } from "../../src/core/schema.js";
import type { Edital } from "../../src/core/types.js";
import { guardedLookup, isPrivateAddress, pinnedFetch } from "../../scripts/fetch-edital-text.mjs";
import { selectTargets } from "../../scripts/select-search-targets.mjs";
import { camposDoEdital } from "../../web/campos.js";

// Hardening of the web search fallback after review v1 and refutation v1 (C1, C2, C3). Fictitious fixtures only.
const NOW = new Date("2025-06-15T15:00:00Z");
const GOV = "https://www.gov.br/exemplo/concurso-2025/resumo";
const ORGAO = "Orgao Federal de Exemplo";

const base = (over: Record<string, unknown> = {}): Edital =>
  editalSchema.parse({
    id: "ed-1",
    fonte: "web",
    urlOriginal: "https://www.gov.br/exemplo/concurso-2025",
    orgao: ORGAO,
    esfera: "federal",
    uf: "DF",
    titulo: "Concurso publico 01/2025",
    publicadoEm: "2025-06-10",
    cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior" }],
    carreiras: ["administrativa"],
    status: "aberto",
    classificadoPor: "regra",
    coletadoEm: "2025-06-10T10:00:00Z",
    ...over,
  });

const validate = (dados: unknown, page: string, extra: Record<string, unknown> = { orgao: ORGAO }) =>
  validateSearch(dados, { now: NOW, publicadoEm: "2025-06-10", sources: new Map([[GOV, page]]), ...extra });
const field = (valor: unknown, trecho: string, over: Record<string, unknown> = {}) => ({ valor, confianca: 0.95, fonteUrl: GOV, trecho, ...over });
const PAGE_HEAD = `${ORGAO} concurso. `;

describe("C1: legacy values win over search", () => {
  const legacy = () => base({ cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior", remuneracao: 5000 }] });
  const searched = validate({ remuneracao: field({ min: 12000, max: 12000 }, "Remuneracao de R$ 12.000,00") }, `${PAGE_HEAD}Remuneracao de R$ 12.000,00`);

  it("applySearch never stores remuneracao when a cargo already has a legacy remuneracao", () => {
    expect(searched.extracao.remuneracao).toBeDefined();
    const out = applySearch(legacy(), searched, { now: NOW });
    expect(out.extracao?.remuneracao).toBeUndefined();
  });

  it("selection treats cargos[].remuneracao as present (published and candidate)", () => {
    const pub = { ...legacy(), extracaoStatus: "parcial", extracaoTentativas: 1, extracao: {} };
    const t = selectTargets({ published: [pub], candidates: [], rawKeys: new Map() })[0]!;
    expect(t.missing).not.toContain("remuneracao");
    const key = (selectTargets({ published: [pub], candidates: [], rawKeys: new Map() })[0] as { key: string }).key;
    const cand = selectTargets({ published: [], candidates: [legacy()], rawKeys: new Map([[key, { id: key, dados: {} }]]) })[0]!;
    expect(cand.missing).not.toContain("remuneracao");
  });

  it("the card shows the legacy value even if a busca confirmado value is stored (old data)", () => {
    const e = base({
      cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior", remuneracao: 5000 }],
      extracao: { remuneracao: { valor: { min: 12000, max: 12000 }, confianca: 0.95, status: "confirmado", origem: "busca", fonteUrl: GOV, trecho: "R$ 12.000,00" } },
    });
    const c = camposDoEdital(e).campos.find((x) => x.id === "remuneracao")!;
    expect(c.linhas).toEqual(["R$ 5.000,00"]);
    expect(c.origem).toBeUndefined();
  });

  it("an edital-origin confirmed extraction still beats the legacy value", () => {
    const e = base({
      cargos: [{ nome: "Analista", carreiraId: "administrativa", escolaridade: "Superior", remuneracao: 5000 }],
      extracao: { remuneracao: { valor: { min: 7000, max: 7000 }, confianca: 0.95, status: "confirmado", trecho: "R$ 7.000,00" } },
    });
    expect(camposDoEdital(e).campos.find((x) => x.id === "remuneracao")!.linhas).toEqual(["R$ 7.000,00"]);
  });
});

describe("C2: confirmado needs the value inside the quote (origem busca)", () => {
  const cases: Array<[string, string, unknown, string, boolean]> = [
    ["dataProva dd/mm/yyyy", "dataProva", "2025-09-14", "A prova sera em 14/09/2025.", true],
    ["dataProva written", "dataProva", "2025-09-14", "A prova sera em 14 de setembro de 2025.", true],
    ["dataProva written with accent and 1o", "dataProva", "2025-03-01", "Prova em 1º de março de 2025.", true],
    ["dataProva iso", "dataProva", "2025-09-14", "prova: 2025-09-14", true],
    ["dataProva different date", "dataProva", "2025-09-14", "A prova sera em 15/09/2025.", false],
    ["dataProva range needs both ends", "dataProva", { de: "2025-09-14", ate: "2025-09-15" }, "Provas em 14/09/2025.", false],
    ["dataProva range with both ends", "dataProva", { de: "2025-09-14", ate: "2025-09-15" }, "Provas em 14/09/2025 e 15/09/2025.", true],
    ["remuneracao digits with pt-BR separators", "remuneracao", { min: 4321.5, max: 4321.5 }, "Remuneracao de R$ 4.321,50.", true],
    ["taxa integer", "taxaInscricao", { min: 70, max: 70 }, "Taxa de inscricao R$ 70,00.", true],
    ["taxa not in the quote", "taxaInscricao", { min: 70, max: 70 }, "Orgao de outro municipio publicou aviso", false],
    ["taxa 70 must not match 170,00", "taxaInscricao", { min: 70, max: 70 }, "Taxa de R$ 170,00.", false],
    ["remuneracao range needs both ends", "remuneracao", { min: 4000, max: 6000 }, "Remuneracao de R$ 4.000,00.", false],
    ["remuneracao range with both ends", "remuneracao", { min: 4000, max: 6000 }, "Remuneracao de R$ 4.000,00 a R$ 6.000,00.", true],
  ];
  for (const [name, f, valor, trecho, ok] of cases) {
    it(`${name}: ${ok ? "confirmado" : "nao_confirmado capped at 0.5"}`, () => {
      const r = validate({ [f]: field(valor, trecho) }, `${PAGE_HEAD}${trecho}`);
      const c = r.extracao[f as "dataProva"];
      expect(c, name).toBeDefined();
      if (ok) expect(c!.status).toBe("confirmado");
      else {
        expect(c!.status).toBe("nao_confirmado");
        expect(c!.confianca).toBeLessThanOrEqual(0.5);
      }
    });
  }
});

describe("issue 3: the page must be about this concurso to confirm", () => {
  const trecho = "Taxa de inscricao R$ 70,00.";
  const dados = { taxaInscricao: field({ min: 70, max: 70 }, trecho) };
  it("orgao in the page text (normalized) confirms", () => {
    expect(validate(dados, `PREFEITURA, ${ORGAO.toUpperCase()}! ${trecho}`).extracao.taxaInscricao!.status).toBe("confirmado");
  });
  it("orgao and numeroEdital both in the page confirm (v2: the number alone no longer does)", () => {
    const r = validate(dados, `${ORGAO} Edital 01/2025. ${trecho}`, { orgao: ORGAO, numeroEdital: "01/2025" });
    expect(r.extracao.taxaInscricao!.status).toBe("confirmado");
    expect(validate(dados, `Edital 01/2025. ${trecho}`, { orgao: "Outro Orgao", numeroEdital: "01/2025" }).extracao.taxaInscricao!.status).toBe("nao_confirmado");
  });
  it("neither orgao nor numero in the page: nao_confirmado capped at 0.84", () => {
    const c = validate(dados, `Pagina sobre outro assunto. ${trecho}`).extracao.taxaInscricao!;
    expect(c.status).toBe("nao_confirmado");
    expect(c.confianca).toBeLessThanOrEqual(0.84);
  });
  it("without orgao or numero to compare, the value is not confirmed", () => {
    expect(validate(dados, `${PAGE_HEAD}${trecho}`, {}).extracao.taxaInscricao!.status).toBe("nao_confirmado");
  });
});

describe("C3: byte-level private address filter", () => {
  const blocked = ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::", "::127.0.0.1", "::ffff:0:7f00:1", "::ffff:127.0.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "127.0.0.1", "10.1.2.3", "169.254.169.254", "172.16.0.1", "192.168.1.1", "0.0.0.0", "224.0.0.1", "100.64.0.1", "not an ip"];
  for (const a of blocked) it(`rejects ${a}`, () => expect(isPrivateAddress(a)).toBe(true));
  for (const a of ["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946", "2a00:1450:4001:81b::200e"]) it(`accepts ${a}`, () => expect(isPrivateAddress(a)).toBe(false));
});

describe("issue 5: addresses are checked at connect time", () => {
  it("guardedLookup refuses a name that resolves to a non-public address, even if an earlier check passed", async () => {
    const lookup = guardedLookup(async () => [{ address: "169.254.169.254", family: 4 }]);
    await expect(new Promise((res, rej) => lookup("rebind.example", { all: true }, (e: Error | null, a: unknown) => (e ? rej(e) : res(a))))).rejects.toThrow(/endereco_nao_publico/);
  });
  it("guardedLookup passes public addresses through (all and single forms)", async () => {
    const lookup = guardedLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    expect(await new Promise((res) => lookup("ok.example", { all: true }, (_e: unknown, a: unknown) => res(a)))).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(await new Promise((res) => lookup("ok.example", {}, (_e: unknown, a: unknown, f: unknown) => res([a, f])))).toEqual(["93.184.216.34", 4]);
  });
  it("pinnedFetch rejects before any connection when the lookup returns a private address", async () => {
    await expect(pinnedFetch("https://rebind.example/x", {}, { lookupImpl: async () => [{ address: "::ffff:a9fe:a9fe", family: 6 }] })).rejects.toThrow();
  });
});

describe("issue 7: a busca nao_confirmado field is selected again and can be upgraded", () => {
  const ncBusca = { valor: { min: 70, max: 70 }, confianca: 0.4, status: "nao_confirmado", origem: "busca", fonteUrl: GOV, trecho: "Taxa R$ 70,00" };
  const pub = (over: Record<string, unknown> = {}) => ({ ...base(), extracaoStatus: "parcial", extracaoTentativas: 1, extracao: { taxaInscricao: ncBusca }, ...over });
  it("selection lists the field as missing while buscaTentativas < 3 and stops at 3", () => {
    expect(selectTargets({ published: [pub({ buscaTentativas: 1 })], candidates: [], rawKeys: new Map() })[0]!.missing).toContain("taxaInscricao");
    expect(selectTargets({ published: [pub({ buscaTentativas: 3 })], candidates: [], rawKeys: new Map() })).toEqual([]);
  });
  it("a confirmado edital-origin or busca field is not listed", () => {
    const ok = { ...ncBusca, status: "confirmado", confianca: 0.9 };
    expect(selectTargets({ published: [pub({ extracao: { taxaInscricao: ok } })], candidates: [], rawKeys: new Map() })[0]!.missing).not.toContain("taxaInscricao");
  });
  it("applySearch upgrades it with a later confirmado busca value, bounded by 3 attempts", () => {
    const e = editalSchema.parse(pub({ buscaTentativas: 1 }));
    const better = validate({ taxaInscricao: field({ min: 70, max: 70 }, "Taxa de inscricao R$ 70,00.") }, `${PAGE_HEAD}Taxa de inscricao R$ 70,00.`);
    const out = applySearch(e, better, { now: NOW });
    expect(out.extracao?.taxaInscricao?.status).toBe("confirmado");
    expect(out.buscaTentativas).toBe(2);
  });
});
