import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editalSchema, extracaoSchema } from "../../src/core/schema.js";
import { buildSampleData } from "../../scripts/build-sample-data.js";
import { EMPTY_FILTERS, LoadError, applyFilters, buildQuery, careerCounts, loadData, parseEditaisFile, parseQuery, recentSorted } from "../../web/data.js";

/** Contract: the client must read exactly what the pipeline publishes (JSON round trip of real output). */
const now = new Date("2025-06-10T15:00:00Z");
const { editais, meta } = buildSampleData(now);
const published = JSON.parse(JSON.stringify({ editais }));
const publishedMeta = JSON.parse(JSON.stringify(meta));

function fakeFetch(map: Record<string, { status: number; body: unknown }>): typeof fetch {
  return (async (url: string) => {
    const r = map[url];
    if (!r) throw new TypeError("network");
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
}

describe("web data contract", () => {
  it("reads published editais.json and meta.json", async () => {
    const out = await loadData(fakeFetch({ "editais.json": { status: 200, body: published }, "meta.json": { status: 200, body: publishedMeta } }));
    expect(out.editais).toHaveLength(editais.length);
    expect(out.meta.sample).toBe(true);
  });
  it("tolerates the legacy bare array", () => {
    expect(parseEditaisFile(published.editais).editais).toHaveLength(editais.length);
  });
  it("review fix: one invalid item is skipped and counted, the valid ones still load", async () => {
    const bad = { ...published.editais[0], urlOriginal: "javascript:alert(1)" };
    const doc = { editais: [bad, ...published.editais.slice(1)] };
    const out = await loadData(fakeFetch({ "editais.json": { status: 200, body: doc }, "meta.json": { status: 200, body: publishedMeta } }));
    expect(out.skipped).toBe(1);
    expect(out.editais).toHaveLength(editais.length - 1);
    expect(parseEditaisFile([...published.editais, 42, null]).skipped).toBe(2);
  });
  it("review fix: when every item is invalid the format drifted, which is an error and not an empty list", () => {
    expect(() => parseEditaisFile({ editais: [{ id: 1 }, { id: 2 }] })).toThrow(LoadError);
    expect(parseEditaisFile({ editais: [] })).toEqual({ editais: [], skipped: 0 });
    expect(() => parseEditaisFile({ nope: true })).toThrow(LoadError);
  });
  it("classifies failures as rede, http and formato", async () => {
    const ok = { status: 200, body: publishedMeta };
    await expect(loadData(fakeFetch({ "meta.json": ok }))).rejects.toMatchObject({ kind: "rede" });
    await expect(loadData(fakeFetch({ "editais.json": { status: 500, body: {} }, "meta.json": ok }))).rejects.toMatchObject({ kind: "http" });
    await expect(loadData(fakeFetch({ "editais.json": { status: 200, body: { editais: [{ id: 1 }] } }, "meta.json": ok }))).rejects.toBeInstanceOf(LoadError);
  });
  it("filters, counts and URL state", () => {
    const recent = recentSorted(parseEditaisFile(published).editais, now);
    expect(recent.length).toBe(editais.length);
    const f = parseQuery("?carreira=saude,juridica,nope&uf=sp&esfera=x");
    expect(f).toEqual({ ...EMPTY_FILTERS, carreiras: ["saude", "juridica"], uf: "SP" });
    expect(buildQuery(f)).toBe("?carreira=saude,juridica&uf=SP");
    expect(applyFilters(recent, { ...EMPTY_FILTERS, carreiras: ["saude"] }).length).toBeGreaterThan(0);
    expect(careerCounts(recent, { ...EMPTY_FILTERS, uf: "ZZ" })).toEqual({});
  });
});

/**
 * Contract with data already published before extraction existed: the CURRENT format ({editais:[...]} written by
 * the pipeline at feat/mvp 47eb687, see test/fixtures/previous) and the legacy bare array must parse with the new
 * schema and keep rendering. Shift-left check: it fails if `extracao` (or any new field) becomes required.
 */
describe("contract: data published before extraction existed", () => {
  const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/previous/${name}`, import.meta.url), "utf8"));
  const current = fixture("editais-current-format.json");
  const legacy = fixture("editais-legacy-array.json");

  it("the current {editais:[...]} format parses completely and no item has extraction fields", () => {
    const out = parseEditaisFile(current);
    expect(out.editais).toHaveLength(current.editais.length);
    expect(out.editais.length).toBeGreaterThan(0);
    for (const e of out.editais) for (const k of ["extracao", "extracaoStatus", "extraidoEm", "modelo"]) expect(e, k).not.toHaveProperty(k);
  });

  it("the legacy bare array still parses (its one invalid item is skipped and counted)", () => {
    const out = parseEditaisFile(legacy);
    expect(out.editais.map((e) => e.id)).toEqual(["legacy-1"]);
  });

  it("old items are recent-sorted and filterable like before", () => {
    const list = recentSorted(parseEditaisFile(current).editais, new Date("2025-06-15T15:00:00Z"));
    expect(list.length).toBe(current.editais.length);
    expect(applyFilters(list, { ...EMPTY_FILTERS, uf: "DF" }).length).toBeGreaterThan(0);
  });

  it("RED/GREEN: the same fixture fails a schema where extracao is required, so the check detects that regression", () => {
    const strict = editalSchema.extend({ extracao: extracaoSchema });
    expect(editalSchema.safeParse(current.editais[0]).success).toBe(true);
    expect(strict.safeParse(current.editais[0]).success).toBe(false);
    const strictStatus = editalSchema.extend({ extracaoStatus: editalSchema.shape.extracaoStatus.unwrap() });
    expect(strictStatus.safeParse(legacy[0]).success).toBe(false);
  });
});
