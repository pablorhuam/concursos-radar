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
    expect(parseEditaisFile(published.editais)).toHaveLength(editais.length);
  });
  it("classifies failures as rede, http and formato", async () => {
    const ok = { status: 200, body: publishedMeta };
    await expect(loadData(fakeFetch({ "meta.json": ok }))).rejects.toMatchObject({ kind: "rede" });
    await expect(loadData(fakeFetch({ "editais.json": { status: 500, body: {} }, "meta.json": ok }))).rejects.toMatchObject({ kind: "http" });
    await expect(loadData(fakeFetch({ "editais.json": { status: 200, body: { editais: [{ id: 1 }] } }, "meta.json": ok }))).rejects.toBeInstanceOf(LoadError);
  });
  it("filters, counts and URL state", () => {
    const recent = recentSorted(parseEditaisFile(published), now);
    expect(recent.length).toBe(editais.length);
    const f = parseQuery("?carreira=saude,juridica,nope&uf=sp&esfera=x");
    expect(f).toEqual({ carreiras: ["saude", "juridica"], uf: "SP", esfera: "" });
    expect(buildQuery(f)).toBe("?carreira=saude,juridica&uf=SP");
    expect(applyFilters(recent, { carreiras: ["saude"], uf: "", esfera: "" }).length).toBeGreaterThan(0);
    expect(careerCounts(recent, { carreiras: [], uf: "ZZ", esfera: "" })).toEqual({});
  });
});
