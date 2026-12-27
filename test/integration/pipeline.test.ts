import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Collector } from "../../src/collectors/types.js";
import { editalId } from "../../src/core/dedupe.js";
import { editalSchema, metaSchema } from "../../src/core/schema.js";
import type { Edital } from "../../src/core/types.js";
import { EDITAIS_KEY, META_KEY, parseServed, runPipeline, type PipelineDeps } from "../../src/pipeline/handler.js";
import { MemoryItemStore, MemoryObjectStore } from "../helpers/fakes.js";
import { makeEdital } from "../unit/helpers.js";

const NOW = new Date("2025-06-15T15:00:00Z");

function mk(over: Partial<Edital> = {}): Edital {
  const e = makeEdital({ fonte: "dou", inscricoesAte: "2025-07-01", ...over });
  return { ...e, id: editalId(e) };
}

function source(fonte: string, fn: () => Edital[] | Promise<Edital[]>): Collector & { calls: number } {
  const c = {
    fonte,
    calls: 0,
    async collect() {
      c.calls += 1;
      return fn();
    },
  };
  return c;
}

function setup(collectors: Collector[], extra: Partial<PipelineDeps> = {}) {
  const objects = new MemoryObjectStore();
  const items = new MemoryItemStore();
  const sleeps: number[] = [];
  const deps = (now = NOW): PipelineDeps => ({
    objects,
    items,
    collectors,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { objects, items, sleeps, deps };
}

const meta = (o: MemoryObjectStore) => metaSchema.parse(JSON.parse(o.text(META_KEY) ?? "null"));
const served = (o: MemoryObjectStore) => parseServed(o.files.get(EDITAIS_KEY)?.body ?? null);

describe("pipeline integration", () => {
  it("partial failure: one source throws, the others are published and meta shows the failed source", async () => {
    const good = source("dou", () => [mk()]);
    const bad = source("estadual-sp", () => {
      throw new Error("HTTP 503");
    });
    const { objects, deps } = setup([good, bad]);

    const summary = await runPipeline({ mode: "collect" }, deps());

    expect(summary.published).toBe(true);
    expect(summary.reason).toBe("partial");
    expect(served(objects).map((e) => e.fonte)).toEqual(["dou"]);
    const m = meta(objects);
    expect(m.sources["dou"]).toEqual({ status: "ok", count: 1 });
    expect(m.sources["estadual-sp"]?.status).toBe("erro");
    expect(m.sources["estadual-sp"]?.erro).toContain("503");
    expect(m.lastSuccessAt).toBe(NOW.toISOString());
  });

  it("retry: a source that fails twice succeeds on the third attempt with exponential backoff", async () => {
    let n = 0;
    const flaky = source("dou", () => {
      n += 1;
      if (n < 3) throw new Error("timeout");
      return [mk()];
    });
    const { objects, sleeps, deps } = setup([flaky], { retryBaseMs: 100 });

    const summary = await runPipeline({ mode: "collect" }, deps());

    expect(flaky.calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(summary.sources["dou"]?.status).toBe("ok");
    expect(served(objects)).toHaveLength(1);
  });

  it("retry: gives up after 3 attempts and records the source as failed", async () => {
    const dead = source("dou", () => {
      throw new Error("down");
    });
    const { deps } = setup([dead]);
    const summary = await runPipeline({ mode: "collect" }, deps());
    expect(dead.calls).toBe(3);
    expect(summary.sources["dou"]?.status).toBe("erro");
  });

  it("total failure keeps the previous editais.json bytes unchanged and records the failure in meta", async () => {
    let fail = false;
    const dou = source("dou", () => {
      if (fail) throw new Error("everything is down");
      return [mk()];
    });
    const { objects, deps } = setup([dou]);
    await runPipeline({ mode: "collect" }, deps());
    const before = Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array());
    expect(before.length).toBeGreaterThan(0);
    const putsBefore = objects.puts.length;
    const copiesBefore = objects.copies.length;

    fail = true;
    const later = new Date("2025-06-15T21:00:00Z");
    const summary = await runPipeline({ mode: "collect" }, deps(later));

    expect(summary.published).toBe(false);
    expect(summary.reason).toBe("total-failure");
    const after = Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array());
    expect(after.equals(before)).toBe(true);
    // Only meta.json was written in the failed run; no version, no copy, no editais.json put.
    const newPuts = objects.puts.slice(putsBefore);
    expect(newPuts.map((p) => p.key)).toEqual([META_KEY]);
    expect(objects.copies).toHaveLength(copiesBefore);
    const m = meta(objects);
    expect(m.sources["dou"]?.status).toBe("erro");
    expect(m.lastSuccessAt).toBe(NOW.toISOString());
    expect(m.generatedAt).toBe(later.toISOString());
  });

  it("dedupe across executions: the same edital twice is one item and a prorrogacao updates inscricoesAte", async () => {
    let current = mk({ inscricoesAte: "2025-07-01" });
    const dou = source("dou", () => [{ ...current }]);
    const { objects, items, deps } = setup([dou]);

    await runPipeline({ mode: "collect" }, deps());
    await runPipeline({ mode: "collect" }, deps(new Date("2025-06-16T15:00:00Z")));
    expect(served(objects)).toHaveLength(1);
    expect(items.rows.size).toBe(1);

    // Prorrogacao: same orgao + numero/ano + fonte, new deadline. Another title wording too.
    current = mk({ inscricoesAte: "2025-07-15", titulo: "Concurso Publico 01/2025 (prorrogado)" });
    const summary = await runPipeline({ mode: "collect" }, deps(new Date("2025-06-17T15:00:00Z")));

    expect(summary.conflicts).toBe(0);
    const list = served(objects);
    expect(list).toHaveLength(1);
    expect(list[0]?.inscricoesAte).toBe("2025-07-15");
    expect(items.rows.size).toBe(1);
    expect([...items.rows.values()][0]?.edital.inscricoesAte).toBe("2025-07-15");
  });

  it("dedupe: an identical re-run does not rewrite stored items (idempotent conditional writes)", async () => {
    const dou = source("dou", () => [mk()]);
    const { items, deps } = setup([dou]);
    await runPipeline({ mode: "collect" }, deps());
    const hashBefore = [...items.rows.values()][0]?.hash;
    await runPipeline({ mode: "collect" }, deps(new Date("2025-06-16T15:00:00Z")));
    expect([...items.rows.values()][0]?.hash).toBe(hashBefore);
  });

  it("dedupe: a conditional write conflict is counted and does not abort the run", async () => {
    const dou = source("dou", () => [mk()]);
    const { items, deps } = setup([dou]);
    items.conflictIds.add(mk().id);
    const summary = await runPipeline({ mode: "collect" }, deps());
    expect(summary.conflicts).toBe(1);
    expect(summary.published).toBe(true);
  });

  it("atomic publish: invalid items from a source or from the store never reach editais.json", async () => {
    const invalid = { ...mk({ titulo: "Invalido" }), urlOriginal: "http://inseguro.example/x" } as Edital;
    const dou = source("dou", () => [mk(), invalid]);
    const { objects, items, deps } = setup([dou]);
    // Corrupt row already in the store (old bad data).
    items.rows.set("bad", { edital: { ...mk({ titulo: "Corrompido", numeroEdital: "77" }), id: "bad", uf: "xx" } as Edital, hash: "h" });

    await runPipeline({ mode: "collect" }, deps());

    for (const put of objects.puts.filter((p) => p.key.endsWith(EDITAIS_KEY))) {
      const doc = JSON.parse(new TextDecoder().decode(put.body)) as { editais: unknown[] };
      for (const e of doc.editais) expect(editalSchema.safeParse(e).success).toBe(true);
    }
    expect(served(objects).map((e) => e.titulo)).toEqual(["Concurso Público 01/2025"]);
  });

  it("atomic publish: a failure while switching the live keys leaves editais.json and meta.json untouched", async () => {
    const dou = source("dou", () => [mk()]);
    const { objects, deps } = setup([dou]);
    await runPipeline({ mode: "collect" }, deps());
    const editaisBefore = Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array());
    const metaBefore = Buffer.from(objects.files.get(META_KEY)?.body ?? new Uint8Array());

    objects.failOn = (op, key) => op === "copy" && key === EDITAIS_KEY;
    const dou2 = source("dou", () => [mk(), mk({ numeroEdital: "02", titulo: "Concurso Publico 02/2025" })]);
    await expect(runPipeline({ mode: "collect" }, { ...deps(new Date("2025-06-16T15:00:00Z")), collectors: [dou2] })).rejects.toThrow(
      /injected copy failure/,
    );

    expect(Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array()).equals(editaisBefore)).toBe(true);
    expect(Buffer.from(objects.files.get(META_KEY)?.body ?? new Uint8Array()).equals(metaBefore)).toBe(true);
  });

  it("atomic publish: live keys are written by copy from a versioned key, with content type and cache headers", async () => {
    const dou = source("dou", () => [mk()]);
    const { objects, deps } = setup([dou]);
    await runPipeline({ mode: "collect" }, deps());

    expect(objects.copies.map((c) => c.dest)).toEqual([EDITAIS_KEY, META_KEY]);
    for (const c of objects.copies) {
      expect(c.src.startsWith("versions/2025-06-15T15-00-00-000Z/")).toBe(true);
      expect(c.opts.contentType).toBe("application/json; charset=utf-8");
      expect(c.opts.cacheControl).toContain("max-age=");
    }
    expect(objects.puts.some((p) => p.key === EDITAIS_KEY)).toBe(false);
  });

  it("old data: a legacy bare-array editais.json is read, invalid legacy items are dropped, and a failed run keeps its bytes", async () => {
    const legacy = readFileSync(new URL("../fixtures/previous/editais-legacy-array.json", import.meta.url), "utf8");
    const dou = source("dou", () => {
      throw new Error("down");
    });
    const { objects, deps } = setup([dou]);
    objects.seed(EDITAIS_KEY, legacy);

    expect(parseServed(objects.files.get(EDITAIS_KEY)?.body ?? null).map((e) => e.id)).toEqual(["legacy-1"]);
    const summary = await runPipeline({ mode: "collect" }, deps());
    expect(summary.published).toBe(false);
    expect(objects.text(EDITAIS_KEY)).toBe(legacy);
    expect(meta(objects).counts.total).toBe(1);
  });

  it("recency: items older than 30 days or with closed enrolment are not published", async () => {
    const dou = source("dou", () => [
      mk(),
      mk({ numeroEdital: "90", publicadoEm: "2025-04-01", titulo: "Antigo" }),
      mk({ numeroEdital: "91", inscricoesAte: "2025-06-10", titulo: "Encerrado" }),
    ]);
    const { objects, deps } = setup([dou]);
    await runPipeline({ mode: "collect" }, deps());
    expect(served(objects)).toHaveLength(1);
  });
});

describe("preview sample data survives runs with no data", () => {
  it("an empty or total-failure run never overwrites sample editais.json and keeps meta.sample=true with its banner", async () => {
    const { buildSampleData, SAMPLE_BANNER } = await import("../../scripts/build-sample-data.js");
    const sample = buildSampleData(NOW);
    const objects = new MemoryObjectStore();
    const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
    await objects.put(EDITAIS_KEY, enc({ editais: sample.editais }), { contentType: "application/json", cacheControl: "public, max-age=60" });
    await objects.put(META_KEY, enc(sample.meta), { contentType: "application/json", cacheControl: "public, max-age=60" });
    const before = Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array());
    expect(before.length).toBeGreaterThan(0);

    // Preview configuration: no collectors, no dispatch (nothing configured), and a collector returning an empty set.
    const configs: Collector[][] = [[], [source("dou", () => [])]];
    for (const collectors of configs) {
      for (const event of [{ mode: "collect" }, { mode: "ingest" }] as const) {
        const items = new MemoryItemStore();
        const summary = await runPipeline(event, { objects, items, collectors, now: () => NOW, sleep: async () => undefined });
        expect(summary.published).toBe(false);
        const after = Buffer.from(objects.files.get(EDITAIS_KEY)?.body ?? new Uint8Array());
        expect(after.equals(before)).toBe(true);
        const m = meta(objects);
        expect(m.sample).toBe(true);
        expect(m.banner).toBe(SAMPLE_BANNER);
      }
    }
    expect(objects.copies).toHaveLength(0);
  });

  it("real data published later replaces the sample and clears the sample flag", async () => {
    const { buildSampleData } = await import("../../scripts/build-sample-data.js");
    const sample = buildSampleData(NOW);
    const objects = new MemoryObjectStore();
    const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
    await objects.put(EDITAIS_KEY, enc({ editais: sample.editais }), { contentType: "application/json", cacheControl: "x" });
    await objects.put(META_KEY, enc(sample.meta), { contentType: "application/json", cacheControl: "x" });
    const summary = await runPipeline(
      { mode: "collect" },
      { objects, items: new MemoryItemStore(), collectors: [source("dou", () => [mk()])], now: () => NOW, sleep: async () => undefined },
    );
    expect(summary.published).toBe(true);
    expect(meta(objects).sample).toBe(false);
    expect(meta(objects).banner).toBeUndefined();
  });
});
