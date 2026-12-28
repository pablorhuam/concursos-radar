import { describe, expect, it } from "vitest";
import { buildMeta, decidePublish } from "../../src/core/publish.js";
import { metaSchema } from "../../src/core/schema.js";
import { makeEdital } from "./helpers.js";

const prevA = makeEdital({ id: "a", fonte: "dou" });
const prevB = makeEdital({ id: "b", fonte: "pci" });
const newA = makeEdital({ id: "a2", fonte: "dou" });

describe("decidePublish", () => {
  it("publishes when all sources ok and set valid", () => {
    const d = decidePublish([prevA], [newA], [{ fonte: "dou", ok: true, editais: [newA] }]);
    expect(d).toMatchObject({ publish: true, reason: "published" });
    expect(d.editais).toEqual([newA]);
    expect(d.sourceStatus["dou"]).toEqual({ status: "ok", count: 1 });
  });

  it("total failure keeps the previous set", () => {
    const d = decidePublish([prevA, prevB], [], [
      { fonte: "dou", ok: false, editais: [], erro: "timeout" },
      { fonte: "pci", ok: false, editais: [], erro: "http 500" },
    ]);
    expect(d).toMatchObject({ publish: false, reason: "total-failure" });
    expect(d.editais).toEqual([prevA, prevB]);
    expect(d.sourceStatus["dou"]).toEqual({ status: "erro", count: 0, erro: "timeout" });
  });

  it("empty valid set keeps the previous set even if sources report ok", () => {
    const d = decidePublish([prevA], [], [{ fonte: "dou", ok: true, editais: [] }]);
    expect(d).toMatchObject({ publish: false, reason: "no-valid-items" });
    expect(d.editais).toEqual([prevA]);
  });

  it("all-invalid new set keeps the previous set", () => {
    const bad = makeEdital({ urlOriginal: "http://insecure.example" });
    const d = decidePublish([prevA], [bad], [{ fonte: "dou", ok: true, editais: [bad] }]);
    expect(d.publish).toBe(false);
    expect(d.editais).toEqual([prevA]);
  });

  it("drops invalid items but publishes the valid ones", () => {
    const bad = makeEdital({ id: "bad", uf: "xx" });
    const d = decidePublish([], [newA, bad], [{ fonte: "dou", ok: true, editais: [newA, bad] }]);
    expect(d.publish).toBe(true);
    expect(d.editais).toEqual([newA]);
  });

  it("partial failure publishes, carries over the failed source's previous items and records status", () => {
    const d = decidePublish([prevA, prevB], [newA], [
      { fonte: "dou", ok: true, editais: [newA] },
      { fonte: "pci", ok: false, editais: [], erro: "http 503" },
    ]);
    expect(d).toMatchObject({ publish: true, reason: "partial" });
    expect(d.editais.map((e) => e.id)).toEqual(["a2", "b"]);
    expect(d.sourceStatus["pci"]?.status).toBe("erro");
    expect(d.sourceStatus["dou"]?.status).toBe("ok");
  });

  it("no sources at all counts as total failure", () => {
    expect(decidePublish([prevA], [], []).publish).toBe(false);
  });
});

describe("buildMeta", () => {
  const now = new Date("2025-07-10T18:00:00Z");
  it("sets lastSuccessAt=now on publish and validates against the schema", () => {
    const d = decidePublish([], [newA], [{ fonte: "dou", ok: true, editais: [newA] }]);
    const m = buildMeta(d, now, "2025-07-09T00:00:00.000Z");
    expect(metaSchema.safeParse(m).success).toBe(true);
    expect(m.lastSuccessAt).toBe(now.toISOString());
    expect(m.counts).toEqual({ total: 1, porCarreira: { administrativa: 1 } });
    expect(m.outrasRate).toBe(0);
    expect(m.sample).toBe(false);
  });
  it("keeps the previous lastSuccessAt when not publishing", () => {
    const d = decidePublish([prevA], [], [{ fonte: "dou", ok: false, editais: [] }]);
    const m = buildMeta(d, now, "2025-07-09T00:00:00.000Z", true);
    expect(m.lastSuccessAt).toBe("2025-07-09T00:00:00.000Z");
    expect(m.sample).toBe(true);
    expect(metaSchema.safeParse(m).success).toBe(true);
  });
});
