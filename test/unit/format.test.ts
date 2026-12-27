import { describe, expect, it } from "vitest";
import { formatAtualizadoEm, isStale } from "../../src/core/format.js";

describe("formatAtualizadoEm", () => {
  it("formats in America/Sao_Paulo", () => {
    expect(formatAtualizadoEm("2025-03-05T17:07:00Z")).toBe("Atualizado em 05/03 14:07 (horario de Brasilia)");
  });
  it("crosses midnight backwards", () => {
    expect(formatAtualizadoEm("2025-01-01T02:05:00Z")).toBe("Atualizado em 31/12 23:05 (horario de Brasilia)");
  });
  it("uses 24h clock at midnight", () => {
    expect(formatAtualizadoEm("2025-03-05T03:00:00Z")).toBe("Atualizado em 05/03 00:00 (horario de Brasilia)");
  });
  it("rejects invalid input", () => {
    expect(() => formatAtualizadoEm("nope")).toThrow(RangeError);
  });
});

describe("isStale", () => {
  const last = "2025-07-10T00:00:00Z";
  const at = (ms: number) => new Date(new Date(last).getTime() + ms);
  const H = 3_600_000;
  it("fresh data is not stale", () => expect(isStale(last, at(H))).toBe(false));
  it("exactly 12h is not stale", () => expect(isStale(last, at(12 * H))).toBe(false));
  it("12h + 1min is stale", () => expect(isStale(last, at(12 * H + 60_000))).toBe(true));
  it("missing or invalid lastSuccessAt is stale", () => {
    expect(isStale(null, at(0))).toBe(true);
    expect(isStale(undefined, at(0))).toBe(true);
    expect(isStale("bad", at(0))).toBe(true);
  });
});
