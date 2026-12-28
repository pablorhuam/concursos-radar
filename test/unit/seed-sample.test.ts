import { describe, expect, it } from "vitest";
import { editalSchema, metaSchema } from "../../src/core/schema.js";
import { seedSample, type SeedClient } from "../../scripts/seed-sample.js";

const NOW = new Date("2025-06-15T15:00:00Z");

function fake(existing: string[] = []): SeedClient & { puts: { key: string; body: string }[] } {
  const keys = new Set(existing);
  const puts: { key: string; body: string }[] = [];
  return {
    puts,
    exists: async (k) => keys.has(k),
    put: async (key, body) => {
      puts.push({ key, body });
      keys.add(key);
    },
  };
}

describe("seed-sample", () => {
  it("publishes editais.json in the served contract and meta.json with sample=true and the banner", async () => {
    const c = fake();
    expect(await seedSample(c, NOW, false)).toBe(true);
    expect(c.puts.map((p) => p.key)).toEqual(["editais.json", "meta.json"]);
    const editais = (JSON.parse(c.puts[0]?.body ?? "") as { editais: unknown[] }).editais;
    expect(editais.length).toBeGreaterThan(0);
    for (const e of editais) editalSchema.parse(e);
    const meta = metaSchema.parse(JSON.parse(c.puts[1]?.body ?? ""));
    expect(meta.sample).toBe(true);
    expect(meta.banner).toContain("DADOS DE AMOSTRA");
  });

  it("never overwrites existing data without --force", async () => {
    for (const existing of [["editais.json"], ["meta.json"], ["editais.json", "meta.json"]]) {
      const c = fake(existing);
      expect(await seedSample(c, NOW, false)).toBe(false);
      expect(c.puts).toEqual([]);
    }
    const forced = fake(["editais.json", "meta.json"]);
    expect(await seedSample(forced, NOW, true)).toBe(true);
    expect(forced.puts).toHaveLength(2);
  });
});
