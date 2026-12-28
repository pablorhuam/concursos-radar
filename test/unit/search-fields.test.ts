import { describe, expect, it } from "vitest";
import { applyExtraction, validateExtraction } from "../../src/core/extraction.js";
import { applySearch, MAX_SEARCH_ATTEMPTS, SEARCH_FIELDS, validateSearch } from "../../src/core/search-fields.js";
import { editalSchema } from "../../src/core/schema.js";
import type { Edital } from "../../src/core/types.js";

// All values below are fictitious fixtures. Nothing here is real concurso data.
const NOW = new Date("2025-06-15T15:00:00Z");
const GOV = "https://www.gov.br/exemplo/concurso-2025/resumo";
const OFF = "https://noticias.exemplo-privado.com/concurso-2025";
const PAGE = "Orgao Federal de Exemplo. Concurso Exemplo 2025. Remuneracao inicial de R$ 4.321,50 a R$ 6.100,00 conforme o edital. Inscricoes de 01/07/2025 ate 31/07/2025.";
const QUOTE = "Remuneracao inicial de R$ 4.321,50 a R$ 6.100,00";

const base = (over: Partial<Edital> = {}): Edital =>
  editalSchema.parse({
    id: "ed-1",
    fonte: "web",
    urlOriginal: "https://www.gov.br/exemplo/concurso-2025",
    orgao: "Orgao Federal de Exemplo",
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

const rem = (over: Record<string, unknown> = {}) => ({
  valor: { min: 4321.5, max: 6100 },
  confianca: 0.93,
  fonteUrl: GOV,
  trecho: QUOTE,
  ...over,
});
const sources = (m: Record<string, string | undefined> = { [GOV]: PAGE }) => new Map(Object.entries(m));
const validate = (dados: unknown, src = sources()) => validateSearch(dados, { now: NOW, publicadoEm: "2025-06-10", sources: src, orgao: "Orgao Federal de Exemplo" });

describe("validateSearch (field-level validation of untrusted search output)", () => {
  it("(a) a field with source, quote found in the page and allowlisted host is confirmado with origem busca and fonteUrl", () => {
    const r = validate({ remuneracao: rem() });
    expect(r.extracao.remuneracao).toMatchObject({
      valor: { min: 4321.5, max: 6100 },
      status: "confirmado",
      origem: "busca",
      fonteUrl: GOV,
      trecho: QUOTE,
    });
    expect(r.extracao.remuneracao?.confianca).toBeGreaterThanOrEqual(0.85);
  });

  it("(b) a field without fonteUrl, without trecho, with http or invalid URL, or implausible stays absent", () => {
    const cases: Record<string, unknown>[] = [
      { remuneracao: rem({ fonteUrl: undefined }) },
      { remuneracao: rem({ trecho: undefined }) },
      { remuneracao: rem({ trecho: "" }) },
      { remuneracao: rem({ fonteUrl: "http://www.gov.br/exemplo" }) },
      { remuneracao: rem({ fonteUrl: "not a url" }) },
      { remuneracao: rem({ fonteUrl: "https://user:pw@www.gov.br/x" }) },
      { remuneracao: rem({ fonteUrl: `https://www.gov.br/${"a".repeat(600)}` }) },
      { remuneracao: rem({ valor: { min: 1, max: 2 } }) },
      { remuneracao: rem({ valor: "muito" }) },
      { remuneracao: null },
    ];
    for (const dados of cases) expect(validate(dados).extracao, JSON.stringify(dados)).toEqual({});
  });

  it("quote not found in the downloaded page: nao_confirmado with confianca <= 0.5", () => {
    const r = validate({ remuneracao: rem({ trecho: "Remuneracao inicial de R$ 9.999,00" }) });
    expect(r.extracao.remuneracao?.status).toBe("nao_confirmado");
    expect(r.extracao.remuneracao?.confianca).toBeLessThanOrEqual(0.5);
    expect(r.extracao.remuneracao?.origem).toBe("busca");
  });

  it("page not downloaded: nao_confirmado with confianca <= 0.5", () => {
    const r = validate({ remuneracao: rem() }, sources({ [GOV]: undefined }));
    expect(r.extracao.remuneracao?.status).toBe("nao_confirmado");
    expect(r.extracao.remuneracao?.confianca).toBeLessThanOrEqual(0.5);
  });

  it("source outside the allowlist is never confirmado, even with the quote in the page and confianca 1", () => {
    const r = validate({ remuneracao: rem({ fonteUrl: OFF, confianca: 1 }) }, sources({ [OFF]: PAGE }));
    expect(r.extracao.remuneracao?.status).toBe("nao_confirmado");
    expect(r.extracao.remuneracao?.confianca).toBeLessThanOrEqual(0.84);
    expect(r.extracao.remuneracao?.fonteUrl).toBe(OFF);
  });

  it("lookalike hosts do not count as allowlisted", () => {
    for (const u of ["https://gov.br.evil.example/x", "https://evilgov.br/x"]) {
      const r = validate({ remuneracao: rem({ fonteUrl: u }) }, sources({ [u]: PAGE }));
      expect(r.extracao.remuneracao?.status, u).toBe("nao_confirmado");
    }
  });

  it("only the searched fields are read: id, urlOriginal, status, orgao, uf and unknown keys are ignored", () => {
    const r = validate({
      id: "pwned",
      urlOriginal: "https://evil.example",
      status: "encerrado",
      orgao: { valor: "Evil", confianca: 1, fonteUrl: GOV, trecho: QUOTE },
      uf: { valor: "SP", confianca: 1, fonteUrl: GOV, trecho: QUOTE },
      cargos: [{ nome: "x" }],
      qualquer: 1,
      remuneracao: rem(),
    });
    expect(Object.keys(r.extracao)).toEqual(["remuneracao"]);
    expect(SEARCH_FIELDS).toEqual(["inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "isencaoDe", "isencaoAte", "remuneracao"]);
  });

  it("non-object output yields nothing", () => {
    for (const raw of [null, "texto", 3, [rem()]]) expect(validate(raw).extracao).toEqual({});
  });
});

describe("applySearch (merge rules)", () => {
  it("(a) fills an absent field, counts the attempt, and never touches id, urlOriginal, status or legacy fields", () => {
    const e = base();
    const out = applySearch(e, validate({ remuneracao: rem() }), { now: NOW });
    expect(out.extracao?.remuneracao).toMatchObject({ origem: "busca", fonteUrl: GOV, status: "confirmado" });
    expect(out).toMatchObject({ id: e.id, urlOriginal: e.urlOriginal, status: e.status, orgao: e.orgao, buscaTentativas: 1 });
    expect(out.buscaEm).toBe(NOW.toISOString());
    expect(editalSchema.safeParse(out).success).toBe(true);
  });

  it("(c) an edital value is never overwritten by search, confirmado or nao_confirmado", () => {
    for (const status of ["confirmado", "nao_confirmado"] as const) {
      const e = base({ extracao: { remuneracao: { valor: { min: 1000, max: 2000 }, confianca: status === "confirmado" ? 0.95 : 0.4, status } } });
      const out = applySearch(e, validate({ remuneracao: rem() }), { now: NOW });
      expect(out.extracao?.remuneracao?.valor, status).toEqual({ min: 1000, max: 2000 });
      expect(out.extracao?.remuneracao?.origem, status).toBeUndefined();
      expect(out.buscaTentativas).toBe(1);
    }
  });

  it("(c) a legacy value from a deterministic source is not overwritten either", () => {
    const e = base({ inscricoesAte: "2025-08-10" });
    const r = validate({ inscricoesAte: { valor: "2025-07-31", confianca: 0.95, fonteUrl: GOV, trecho: "ate 31/07/2025" } });
    expect(r.extracao.inscricoesAte).toBeDefined();
    const out = applySearch(e, r, { now: NOW });
    expect(out.inscricoesAte).toBe("2025-08-10");
    expect(out.extracao?.inscricoesAte).toBeUndefined();
  });

  it("(c) a later edital extraction replaces a busca value, even with a nao_confirmado edital value", () => {
    const searched = applySearch(base(), validate({ remuneracao: rem() }), { now: NOW });
    expect(searched.extracao?.remuneracao?.origem).toBe("busca");
    const doc = "Remuneracao de R$ 3.000,00 a R$ 5.000,00.";
    for (const confianca of [0.95, 0.4]) {
      const res = validateExtraction({ remuneracao: { valor: { min: 3000, max: 5000 }, confianca, trecho: "Remuneracao de R$ 3.000,00 a R$ 5.000,00" } }, { now: NOW, publicadoEm: "2025-06-10", sourceText: doc });
      const out = applyExtraction(searched, res, { now: NOW });
      expect(out.extracao?.remuneracao?.valor, String(confianca)).toEqual({ min: 3000, max: 5000 });
      expect(out.extracao?.remuneracao?.origem).toBeUndefined();
      expect(out.extracao?.remuneracao?.fonteUrl).toBeUndefined();
    }
  });

  it("an edital extraction that does not have the field keeps the busca value", () => {
    const searched = applySearch(base(), validate({ remuneracao: rem() }), { now: NOW });
    const res = validateExtraction({ uf: { valor: "DF", confianca: 0.95, trecho: "DF" } }, { now: NOW, sourceText: "Brasilia DF" });
    const out = applyExtraction(searched, res, { now: NOW });
    expect(out.extracao?.remuneracao?.origem).toBe("busca");
  });

  it("a nao_confirmado busca value can be replaced by a later confirmado busca value, but not the other way around", () => {
    const weak = applySearch(base(), validate({ remuneracao: rem({ trecho: "texto que nao esta na pagina" }) }), { now: NOW });
    expect(weak.extracao?.remuneracao?.status).toBe("nao_confirmado");
    const strong = applySearch(weak, validate({ remuneracao: rem() }), { now: NOW });
    expect(strong.extracao?.remuneracao?.status).toBe("confirmado");
    const again = applySearch(strong, validate({ remuneracao: rem({ valor: { min: 9000, max: 9500 }, trecho: "nao esta" }) }), { now: NOW });
    expect(again.extracao?.remuneracao?.valor).toEqual({ min: 4321.5, max: 6100 });
  });

  it("buscaTentativas is bounded: it moves on every applied result and nothing is applied after the limit", () => {
    let e = base();
    for (let i = 0; i < MAX_SEARCH_ATTEMPTS; i += 1) e = applySearch(e, validate({}), { now: NOW });
    expect(e.buscaTentativas).toBe(MAX_SEARCH_ATTEMPTS);
    const after = applySearch(e, validate({ remuneracao: rem() }), { now: NOW });
    expect(after.buscaTentativas).toBe(MAX_SEARCH_ATTEMPTS);
    expect(after.extracao?.remuneracao).toBeUndefined();
  });

  it("a busca value contradicting other dates is demoted to nao_confirmado", () => {
    const e = base({ extracao: { inscricoesAte: { valor: "2025-07-10", confianca: 0.95, status: "confirmado" } } });
    const page = "Inscricoes a partir de 20/07/2025.";
    const r = validate({ inscricoesDe: { valor: "2025-07-20", confianca: 0.95, fonteUrl: GOV, trecho: "Inscricoes a partir de 20/07/2025" } }, sources({ [GOV]: page }));
    const out = applySearch(e, r, { now: NOW });
    expect(out.extracao?.inscricoesDe?.status).toBe("nao_confirmado");
  });
});

describe("contract: editais.json written before this feature", () => {
  it("parses unchanged (no origem, fonteUrl, buscaTentativas or buscaEm) and a busca campo round-trips", () => {
    const legacy = {
      id: "old-1",
      fonte: "web",
      urlOriginal: "https://www.gov.br/velho",
      orgao: "Orgao Antigo",
      esfera: "federal",
      uf: "DF",
      titulo: "Concurso antigo",
      publicadoEm: "2025-01-10",
      cargos: [],
      carreiras: [],
      status: "aberto",
      classificadoPor: "regra",
      coletadoEm: "2025-01-10T10:00:00Z",
      extracao: { remuneracao: { valor: { min: 2000, max: 3000 }, confianca: 0.9, status: "confirmado", trecho: "R$ 2.000,00" } },
      extracaoStatus: "parcial",
      extracaoTentativas: 1,
    };
    const r = editalSchema.parse(legacy);
    expect(r).toEqual(legacy);
    expect(r.extracao?.remuneracao?.origem).toBeUndefined();
    const withBusca = editalSchema.parse({ ...legacy, buscaTentativas: 2, buscaEm: NOW.toISOString(), extracao: { remuneracao: { ...legacy.extracao.remuneracao, origem: "busca", fonteUrl: GOV } } });
    expect(withBusca.extracao?.remuneracao?.origem).toBe("busca");
    for (const bad of [{ origem: "model" }, { fonteUrl: "http://x.gov.br" }, { fonteUrl: `https://${"a".repeat(600)}.gov.br` }]) {
      expect(editalSchema.safeParse({ ...legacy, extracao: { remuneracao: { ...legacy.extracao.remuneracao, ...bad } } }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(editalSchema.safeParse({ ...legacy, buscaTentativas: 4 }).success).toBe(false);
  });
});
