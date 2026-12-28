import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createDouCollector,
  HttpDouSource,
  isConcursoArticle,
  parseDouXml,
  robotsAllows,
  RobotsDisallowedError,
  USER_AGENT,
  type DouSource,
} from "../../src/collectors/dou.js";
import { editalSchema } from "../../src/core/schema.js";

const xml = readFileSync(new URL("../fixtures/dou/inlabs-do3-sample.xml", import.meta.url), "utf8");

describe("DOU parser (INLABS format fixture)", () => {
  it("parses articles and keeps only concurso notices from Secao 3", () => {
    const all = parseDouXml(xml);
    expect(all).toHaveLength(3);
    expect(all.filter(isConcursoArticle).map((a) => a.id)).toEqual(["31000001"]);
  });

  it("excludes licitacao/pregao even though the text says edital", () => {
    const lic = parseDouXml(xml).find((a) => a.id === "31000002");
    expect(lic && isConcursoArticle(lic)).toBe(false);
  });

  it("collector yields valid classified editais with dates, vagas, cargos and deadline from the text", async () => {
    const source: DouSource = { fetchDay: async () => [xml] };
    const collector = createDouCollector({ source, daysBack: 1 });
    const got = await collector.collect(new Date("2025-06-10T15:00:00Z"));
    expect(got).toHaveLength(1);
    const e = got[0];
    expect(editalSchema.safeParse(e).success).toBe(true);
    expect(e).toMatchObject({
      fonte: "dou",
      esfera: "federal",
      orgao: "Fundação Exemplo de Pesquisa",
      publicadoEm: "2025-06-10",
      inscricoesAte: "2025-07-11",
      vagas: 25,
      numeroEdital: "1",
      anoEdital: 2025,
      urlOriginal: "https://www.in.gov.br/web/dou/-/edital-n-1-de-9-de-junho-de-2025-31000001",
    });
    expect(e?.cargos.map((c) => c.nome)).toEqual(["Analista de Tecnologia da Informação", "Auditor Fiscal", "Técnico Administrativo"]);
    expect(e?.carreiras).toEqual(expect.arrayContaining(["tecnologia-informacao", "fiscal-tributaria", "administrativa"]));
  });

  it("asks the source for each day back, today included", async () => {
    const days: string[] = [];
    const source: DouSource = {
      fetchDay: async (d) => {
        days.push(d);
        return [];
      },
    };
    await createDouCollector({ source, daysBack: 3 }).collect(new Date("2025-06-10T15:00:00Z"));
    expect(days).toEqual(["2025-06-10", "2025-06-09", "2025-06-08"]);
  });
});

describe("robots.txt handling", () => {
  it("Disallow: / for everyone blocks every path (the real in.gov.br answer on the build date)", () => {
    expect(robotsAllows("User-agent: *\nDisallow: /", "/leiturajornal")).toBe(false);
  });
  it("allows when no rule matches and respects a more specific Allow", () => {
    expect(robotsAllows("User-agent: *\nDisallow: /private", "/public")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow: /\nAllow: /dados", "/dados/x")).toBe(true);
    expect(robotsAllows("User-agent: Other\nDisallow: /", "/x")).toBe(true);
  });
  it("our own product token wins over the wildcard group", () => {
    expect(robotsAllows("User-agent: *\nDisallow: /\n\nUser-agent: concursos-radar\nAllow: /", "/x")).toBe(true);
  });
});

describe("HttpDouSource", () => {
  const res = (body: string, status = 200) => new Response(body, { status });

  it("refuses to fetch the page when robots.txt disallows it, and never requests the page", async () => {
    const urls: string[] = [];
    const source = new HttpDouSource({
      urlForDay: (d) => `https://www.in.gov.br/leiturajornal?data=${d}`,
      delayMs: 0,
      fetchImpl: async (u) => {
        urls.push(String(u));
        return res("User-agent: *\nDisallow: /");
      },
    });
    await expect(source.fetchDay("2025-06-10")).rejects.toBeInstanceOf(RobotsDisallowedError);
    expect(urls).toEqual(["https://www.in.gov.br/robots.txt"]);
  });

  it("identifies itself with the project User-Agent and returns the body when allowed", async () => {
    const seen: { url: string; ua: string | null }[] = [];
    const source = new HttpDouSource({
      urlForDay: (d) => `https://example.gov.br/do3/${d}.xml`,
      delayMs: 0,
      fetchImpl: async (u, init) => {
        seen.push({ url: String(u), ua: new Headers(init?.headers).get("User-Agent") });
        return String(u).endsWith("robots.txt") ? res("User-agent: *\nDisallow: /admin") : res("<xml/>");
      },
    });
    expect(await source.fetchDay("2025-06-10")).toEqual(["<xml/>"]);
    expect(seen.every((s) => s.ua === USER_AGENT)).toBe(true);
    expect(USER_AGENT).toBe("concursos-radar/1.0 (+https://github.com/pablorhuam/concursos-radar)");
  });

  it("spaces requests out (rate limit) and fails on HTTP errors so the pipeline can retry", async () => {
    const sleeps: number[] = [];
    const source = new HttpDouSource({
      urlForDay: () => "https://example.gov.br/x.xml",
      delayMs: 5000,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async (u) => (String(u).endsWith("robots.txt") ? res("", 404) : res("boom", 503)),
    });
    await expect(source.fetchDay("2025-06-10")).rejects.toThrow(/HTTP 503/);
    expect(sleeps.length).toBeGreaterThan(0);
  });

  it("rejects non-https endpoints", async () => {
    const source = new HttpDouSource({ urlForDay: () => "http://example.gov.br/x", fetchImpl: async () => res("") });
    await expect(source.fetchDay("2025-06-10")).rejects.toThrow(/https/);
  });
});
