import { describe, expect, it } from "vitest";
import { editalSchema, metaSchema } from "../../src/core/schema.js";
import { makeEdital } from "./helpers.js";

describe("editalSchema", () => {
  it("accepts a valid edital", () => expect(editalSchema.safeParse(makeEdital()).success).toBe(true));
  it("accepts datetime with offset", () => {
    expect(editalSchema.safeParse(makeEdital({ publicadoEm: "2025-06-10T09:00:00-03:00" })).success).toBe(true);
  });
  it.each([
    ["http url", { urlOriginal: "http://www.gov.br/x" }],
    ["bad uf", { uf: "sp" }],
    ["bad esfera", { esfera: "global" as never }],
    ["bad date", { publicadoEm: "10/06/2025" }],
    ["unknown carreira", { carreiras: ["x" as never] }],
    ["negative vagas", { vagas: -1 }],
    ["empty titulo", { titulo: "" }],
  ])("rejects %s", (_n, over) => {
    expect(editalSchema.safeParse(makeEdital(over)).success).toBe(false);
  });
});

describe("metaSchema", () => {
  it("rejects outrasRate above 1", () => {
    const m = { generatedAt: "2025-07-10T18:00:00Z", lastSuccessAt: null, sources: {}, sample: false, counts: { total: 0, porCarreira: {} }, outrasRate: 2 };
    expect(metaSchema.safeParse(m).success).toBe(false);
    expect(metaSchema.safeParse({ ...m, outrasRate: 0 }).success).toBe(true);
  });
});
