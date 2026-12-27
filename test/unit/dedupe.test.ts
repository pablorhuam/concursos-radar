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
