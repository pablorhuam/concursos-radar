import { describe, expect, it } from "vitest";
import { editalId, mergeEditais, primaryKey, secondaryKey } from "../../src/core/dedupe.js";
import { makeEdital } from "./helpers.js";

describe("keys", () => {
  it("primary key ignores accents, case and spacing of orgao", () => {
    const a = makeEdital({ orgao: "Prefeitura de São Paulo" });
    const b = makeEdital({ orgao: "  PREFEITURA DE SAO PAULO " });
    expect(primaryKey(a)).toBe(primaryKey(b));
  });
  it("primary key differs by fonte, numero and ano", () => {
    const base = makeEdital();
    expect(primaryKey(makeEdital({ fonte: "pci" }))).not.toBe(primaryKey(base));
    expect(primaryKey(makeEdital({ numeroEdital: "02" }))).not.toBe(primaryKey(base));
    expect(primaryKey(makeEdital({ anoEdital: 2024 }))).not.toBe(primaryKey(base));
  });
  it("primary key is null without numero/ano", () => {
    expect(primaryKey(makeEdital({ numeroEdital: undefined }))).toBeNull();
    expect(primaryKey(makeEdital({ anoEdital: undefined }))).toBeNull();
  });
  it("secondary key uses orgao + titulo + abertura, falling back to publicadoEm", () => {
    const a = makeEdital({ titulo: "Concurso Público 01/2025", inscricoesDe: "2025-06-15" });
    const b = makeEdital({ titulo: "CONCURSO PUBLICO 01/2025", inscricoesDe: "2025-06-15T10:00:00-03:00" });
    expect(secondaryKey(a)).toBe(secondaryKey(b));
    expect(secondaryKey(makeEdital({ inscricoesDe: "2025-06-16" }))).not.toBe(secondaryKey(a));
    expect(secondaryKey(makeEdital({ inscricoesDe: undefined }))).toBe(secondaryKey(makeEdital({ inscricoesDe: undefined })));
  });
  it("editalId falls back to the secondary key", () => {
    const e = makeEdital({ numeroEdital: undefined });
    expect(editalId(e)).toBe(secondaryKey(e));
    expect(editalId(makeEdital())).toBe(primaryKey(makeEdital()));
  });
});

describe("mergeEditais", () => {
  it("does not duplicate and updates inscricoesAte on prorrogacao", () => {
    const old = makeEdital({ id: "keep-me", inscricoesAte: "2025-07-01", coletadoEm: "2025-06-10T12:00:00Z" });
    const upd = makeEdital({ id: "other", inscricoesAte: "2025-07-15", coletadoEm: "2025-06-20T12:00:00Z" });
    const out = mergeEditais([old], [upd]);
    expect(out).toHaveLength(1);
    expect(out[0]?.id).toBe("keep-me");
    expect(out[0]?.inscricoesAte).toBe("2025-07-15");
    expect(out[0]?.coletadoEm).toBe("2025-06-20T12:00:00Z");
  });

  it("matches by secondary key when numero/ano are missing", () => {
    const a = makeEdital({ numeroEdital: undefined, anoEdital: undefined });
    const b = makeEdital({ numeroEdital: undefined, anoEdital: undefined, vagas: 50 });
    const out = mergeEditais([a], [b]);
    expect(out).toHaveLength(1);
    expect(out[0]?.vagas).toBe(50);
  });

  it("matches across sources via secondary key", () => {
    const a = makeEdital({ fonte: "dou", numeroEdital: "01" });
    const b = makeEdital({ fonte: "pci", numeroEdital: "01", urlOriginal: "https://www.gov.br/outro" });
    expect(mergeEditais([a], [b])).toHaveLength(1);
  });

  it("appends genuinely new items and dedupes within the incoming batch", () => {
    const a = makeEdital();
    const c = makeEdital({ numeroEdital: "09", titulo: "Concurso 09/2025", orgao: "Outro Orgao" });
    const out = mergeEditais([a], [c, c]);
    expect(out).toHaveLength(2);
  });

  it("keeps the earliest publicadoEm and never overwrites manual classification", () => {
    const old = makeEdital({ publicadoEm: "2025-06-01", classificadoPor: "manual", carreiras: ["saude"] });
    const upd = makeEdital({ publicadoEm: "2025-06-10" });
    const out = mergeEditais([old], [upd]);
    expect(out[0]?.publicadoEm).toBe("2025-06-01");
    expect(out[0]?.classificadoPor).toBe("manual");
    expect(out[0]?.carreiras).toEqual(["saude"]);
  });

  it("does not mutate its inputs", () => {
    const old = makeEdital({ inscricoesAte: "2025-07-01" });
    const snapshot = structuredClone(old);
    mergeEditais([old], [makeEdital({ inscricoesAte: "2025-07-30" })]);
    expect(old).toEqual(snapshot);
  });
});

describe("review fix: headless never overrides a trusted-source record", () => {
  const trusted = makeEdital({
    fonte: "dou",
    status: "suspenso",
    urlOriginal: "https://www.gov.br/oficial/edital",
    titulo: "Concurso Publico 01/2025",
    numeroEdital: undefined,
    anoEdital: undefined,
    inscricoesAte: "2025-07-01",
    classificadoPor: "regra",
  });
  const headless = makeEdital({
    id: "h-1",
    fonte: "headless",
    status: "aberto",
    urlOriginal: "https://outro.gov.br/x",
    numeroEdital: undefined,
    anoEdital: undefined,
    inscricoesAte: "2025-12-31",
    vagas: 999,
    banca: "Banca Falsa",
    cargos: [{ nome: "Cargo Falso", carreiraId: "juridica", escolaridade: "Superior" }],
    carreiras: ["juridica"],
    classificadoPor: "headless",
  });

  it("keeps status, URL, title, deadline, cargos and publication date of the trusted record", () => {
    const out = mergeEditais([trusted], [headless]);
    expect(out).toHaveLength(1);
    const m = out[0]!;
    expect(m.status).toBe("suspenso");
    expect(m.urlOriginal).toBe("https://www.gov.br/oficial/edital");
    expect(m.inscricoesAte).toBe("2025-07-01");
    expect(m.cargos).toEqual(trusted.cargos);
    expect(m.carreiras).toEqual(trusted.carreiras);
    expect(m.publicadoEm).toBe(trusted.publicadoEm);
    expect(m.fonte).toBe("dou");
  });

  it("may only fill fields the trusted record does not have", () => {
    const m = mergeEditais([trusted], [headless])[0]!;
    expect(m.vagas).toBe(999);
    expect(m.banca).toBe("Banca Falsa");
    // Identity fields stay as the trusted source reported them.
    expect(m.numeroEdital).toBe(trusted.numeroEdital);
    expect(m.anoEdital).toBe(trusted.anoEdital);
  });

  it("a trusted observation still overrides a record first seen by headless, and takes over its fonte", () => {
    const first = mergeEditais([], [headless]);
    const m = mergeEditais(first, [trusted])[0]!;
    expect(m.status).toBe("suspenso");
    expect(m.urlOriginal).toBe("https://www.gov.br/oficial/edital");
    expect(m.fonte).toBe("dou");
    // The record keeps its id, so the store row stays the same one.
    expect(m.id).toBe("h-1");
    // After the takeover headless cannot change it any more.
    const again = mergeEditais([m], [{ ...headless, status: "encerrado", urlOriginal: "https://x.gov.br/y" }])[0]!;
    expect(again.status).toBe("suspenso");
    expect(again.urlOriginal).toBe("https://www.gov.br/oficial/edital");
  });

  it("headless over headless still updates normally", () => {
    const m = mergeEditais([headless], [{ ...headless, status: "encerrado" }])[0]!;
    expect(m.status).toBe("encerrado");
  });
});
