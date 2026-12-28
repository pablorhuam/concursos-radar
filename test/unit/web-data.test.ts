import { describe, expect, it } from "vitest";
import { buildSampleData } from "../../scripts/build-sample-data.js";
import { LoadError, applyFilters, buildQuery, careerCounts, loadData, parseEditaisFile, parseQuery, recentSorted } from "../../web/data.js";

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
    expect(f).toEqual({ carreiras: ["saude", "juridica"], uf: "SP", esfera: "" });
    expect(buildQuery(f)).toBe("?carreira=saude,juridica&uf=SP");
    expect(applyFilters(recent, { carreiras: ["saude"], uf: "", esfera: "" }).length).toBeGreaterThan(0);
    expect(careerCounts(recent, { carreiras: [], uf: "ZZ", esfera: "" })).toEqual({});
  });
});
