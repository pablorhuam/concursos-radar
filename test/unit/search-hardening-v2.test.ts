import { request as httpRequest, createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateSearch, valueInQuote } from "../../src/core/search-fields.js";
import { MAX_BYTES, fetchDocument, htmlToText, pinnedFetch } from "../../scripts/fetch-edital-text.mjs";

// Hardening after review v2 (issues 1 to 6). Fictitious fixtures only.
const NOW = new Date("2026-06-15T15:00:00Z");
const GOV = "https://www.gov.br/exemplo/concurso-2026/resumo";
const field = (valor: unknown, trecho: string) => ({ valor, confianca: 0.95, fonteUrl: GOV, trecho });
const validate = (dados: unknown, page: string, extra: Record<string, unknown>) =>
  validateSearch(dados, { now: NOW, publicadoEm: "2026-06-10", sources: new Map([[GOV, page]]), ...extra });

describe("issue 1: htmlToText is linear on hostile HTML", () => {
  const bound = (html: string) => {
    const t0 = Date.now();
    htmlToText(html);
    return Date.now() - t0;
  };
  it("640 KB of unclosed <script> finishes under one second", () => {
    expect(bound("<script>".repeat(80_000))).toBeLessThan(1000);
  });
  it("unclosed comments, styles and bare '<' also finish under one second", () => {
    expect(bound("<!--".repeat(160_000))).toBeLessThan(1000);
    expect(bound("<style>".repeat(90_000))).toBeLessThan(1000);
    expect(bound("<a ".repeat(200_000))).toBeLessThan(1000);
  });
  it("a 20 MB page is capped before the regexes", () => {
    expect(bound("<p>texto</p>".repeat(1_700_000))).toBeLessThan(3000);
  });
  it("normal pages still lose scripts, styles and comments but keep text", () => {
    const t = htmlToText("<p>Ola</p><script>var a=1</script><style>p{}</style><!-- x --><p>Mundo &amp; fim</p>");
    expect(t).toBe("Ola\nMundo & fim");
  });
});

describe("issue 2: money needs a currency anchor", () => {
  it("'Lei 70 de 2020 e 100 vagas' does not confirm a fee of 70", () => {
    expect(valueInQuote("taxaInscricao", { min: 70, max: 70 }, "Lei 70 de 2020 e 100 vagas")).toBe(false);
  });
  it("'3.000 candidatos' does not confirm a remuneration of 3000", () => {
    expect(valueInQuote("remuneracao", { min: 3000, max: 3000 }, "Mais de 3.000 candidatos inscritos")).toBe(false);
  });
  it("R$, R$ without space and 'reais' anchors confirm", () => {
    expect(valueInQuote("taxaInscricao", { min: 70, max: 70 }, "Taxa R$ 70,00")).toBe(true);
    expect(valueInQuote("taxaInscricao", { min: 70, max: 70 }, "Taxa R$70")).toBe(true);
    expect(valueInQuote("taxaInscricao", { min: 70, max: 70 }, "Taxa de 70 reais")).toBe(true);
    expect(valueInQuote("remuneracao", { min: 4000, max: 6000 }, "de R$ 4.000,00 a 6.000,00")).toBe(true);
  });
  it("a range's second amount needs a currency form: a count of vagas, dias or horas is not money", () => {
    expect(valueInQuote("taxaInscricao", { min: 70, max: 70 }, "R$ 700,00 e 70 vagas")).toBe(false);
    expect(valueInQuote("taxaInscricao", { min: 2, max: 2 }, "R$ 320 e 2 vagas")).toBe(false);
    expect(valueInQuote("taxaInscricao", { min: 10, max: 10 }, "R$ 1.500,00 a 10 dias")).toBe(false);
  });
  it("legitimate ranges keep confirming", () => {
    expect(valueInQuote("taxaInscricao", { min: 150, max: 320 }, "R$ 150,00 a R$ 320,00")).toBe(true);
    expect(valueInQuote("taxaInscricao", { min: 150, max: 320 }, "R$ 150,00 a 320,00")).toBe(true);
    expect(valueInQuote("remuneracao", { min: 4000, max: 6000 }, "de R$ 4.000,00 a 6.000,00 reais")).toBe(true);
    expect(valueInQuote("remuneracao", { min: 21000, max: 23000 }, "R$ 21.000,00 e 23.000,00")).toBe(true);
    expect(valueInQuote("taxaInscricao", { min: 85, max: 85 }, "taxa de 85 reais")).toBe(true);
  });
  it("end to end: the false positive is nao_confirmado", () => {
    const q = "Lei 70 de 2020 e 100 vagas";
    const r = validate({ taxaInscricao: field({ min: 70, max: 70 }, q) }, `Orgao Federal de Exemplo ${q}`, { orgao: "Orgao Federal de Exemplo" });
    expect(r.extracao.taxaInscricao!.status).toBe("nao_confirmado");
  });
});

describe("issue 3: page identity", () => {
  const trecho = "Taxa de inscricao R$ 70,00.";
  const dados = { taxaInscricao: field({ min: 70, max: 70 }, trecho) };
  const status = (page: string, extra: Record<string, unknown>) => validate(dados, page, extra).extracao.taxaInscricao!.status;
  it("orgao SES does not match inside 'sessoes'", () => {
    expect(status(`Sessoes da camara. ${trecho}`, { orgao: "SES" })).toBe("nao_confirmado");
  });
  it("orgao SES as a whole word confirms", () => {
    expect(status(`SES abre concurso. ${trecho}`, { orgao: "SES" })).toBe("confirmado");
  });
  it("a page for 01/2026 does not confirm edital 09/2026 of the same orgao", () => {
    expect(status(`Prefeitura de Campinas, Edital 01/2026. ${trecho}`, { orgao: "Prefeitura de Campinas", numeroEdital: "09/2026" })).toBe("nao_confirmado");
  });
  it("orgao and number both present confirm (number with year from anoEdital too)", () => {
    expect(status(`Prefeitura de Campinas, Edital 09/2026. ${trecho}`, { orgao: "Prefeitura de Campinas", numeroEdital: "09/2026" })).toBe("confirmado");
    expect(status(`Prefeitura de Campinas, Edital n 09/2026. ${trecho}`, { orgao: "Prefeitura de Campinas", numeroEdital: "09", anoEdital: 2026 })).toBe("confirmado");
  });
  it("number alone without the orgao does not confirm", () => {
    expect(status(`Edital 09/2026. ${trecho}`, { orgao: "Prefeitura de Campinas", numeroEdital: "09/2026" })).toBe("nao_confirmado");
  });
  it("number 9/2026 does not match 19/2026", () => {
    expect(status(`Prefeitura de Campinas, Edital 19/2026. ${trecho}`, { orgao: "Prefeitura de Campinas", numeroEdital: "9/2026" })).toBe("nao_confirmado");
  });
});

describe("issue 4: robots.txt is read through a streaming cap", () => {
  it("pulls at most the cap (plus one chunk) from a hostile robots.txt body", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(65_536).fill(120);
    const fetchImpl = async (url: string) => {
      if (!url.endsWith("/robots.txt")) return new Response("nao", { status: 404 });
      let n = 0;
      const body = new ReadableStream({
        pull(c) {
          if (n++ >= 80) return c.close();
          pulled += chunk.length;
          c.enqueue(chunk);
        },
      });
      return new Response(body, { status: 200 });
    };
    await fetchDocument("https://www.gov.br/x", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(pulled).toBeLessThanOrEqual(500_000 + 2 * 65_536);
  });
});

describe("issue 5: pinnedFetch success path through an injectable transport", () => {
  let server: Server;
  let port = 0;
  const seen: Array<{ host: string | undefined; path: string | undefined }> = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ host: req.headers.host, path: req.url });
      if (req.url === "/robots.txt") {
        res.writeHead(404).end();
      } else if (req.url === "/ok") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-teste": "a" }).end(`<p>${"Concurso publico de exemplo com texto suficiente. ".repeat(8)}</p>`);
      } else if (req.url === "/to-internal") {
        res.writeHead(302, { location: "https://interno.example.org/x" }).end();
      } else if (req.url === "/to-http") {
        res.writeHead(302, { location: "http://www.exemplo.example.org/x" }).end();
      } else if (req.url === "/to-ok") {
        res.writeHead(301, { location: "/ok" }).end();
      } else if (req.url === "/big") {
        res.writeHead(200, { "content-type": "text/html" });
        const piece = Buffer.alloc(1024 * 1024, 97);
        let i = 0;
        const write = (): void => {
          while (i < 17) {
            i += 1;
            if (!res.write(piece)) return void res.once("drain", write);
          }
          res.end();
        };
        write();
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
  let guardCalls = 0;
  // Stands in for node:https: runs the connect-time lookup the real request would run, then talks to the local server.
  const requestImpl = (url: URL, options: Record<string, unknown>, cb: (res: import("node:http").IncomingMessage) => void) => {
    const lookup = options["lookup"] as (h: string, o: object, c: (e: Error | null, a?: unknown) => void) => void;
    guardCalls += 1;
    const req = httpRequest({ host: "127.0.0.1", port, path: url.pathname + url.search, method: "GET", headers: { ...(options["headers"] as object), host: url.host }, signal: options["signal"] as AbortSignal }, cb);
    lookup(url.hostname, { all: true }, (err) => {
      if (err) req.destroy(err);
    });
    return req;
  };
  const fetchImpl = (url: string, init: unknown) => pinnedFetch(url, init as never, { lookupImpl: async () => PUBLIC, requestImpl } as never);
  const resolveImpl = async (h: string) => (h === "interno.example.org" ? [{ address: "10.0.0.5", family: 4 }] : PUBLIC);

  it("returns status, headers and a readable body (200)", async () => {
    const res = await pinnedFetch("https://www.exemplo.example.org/ok", { headers: { "user-agent": "t" } }, { lookupImpl: async () => PUBLIC, requestImpl } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-teste")).toBe("a");
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Concurso publico de exemplo");
    expect(seen.at(-1)).toEqual({ host: "www.exemplo.example.org", path: "/ok" });
    expect(guardCalls).toBeGreaterThan(0);
  });
  it("fetchDocument downloads the page, and follows a redirect hop with the same checks", async () => {
    const r = await fetchDocument("https://www.exemplo.example.org/to-ok", { publicHttps: true, fetchImpl: fetchImpl as never, resolveImpl });
    expect(r.text).toContain("Concurso publico de exemplo");
  });
  it("re-checks every redirect hop: an internal target and an http target are refused", async () => {
    expect(await fetchDocument("https://www.exemplo.example.org/to-internal", { publicHttps: true, fetchImpl: fetchImpl as never, resolveImpl })).toEqual({ reason: "redirect_host" });
    expect(await fetchDocument("https://www.exemplo.example.org/to-http", { publicHttps: true, fetchImpl: fetchImpl as never, resolveImpl })).toEqual({ reason: "redirect_host" });
  });
  it("enforces the byte cap on a streamed body without content-length", async () => {
    expect(MAX_BYTES).toBe(15 * 1024 * 1024);
    expect(await fetchDocument("https://www.exemplo.example.org/big", { publicHttps: true, fetchImpl: fetchImpl as never, resolveImpl })).toEqual({ reason: "tamanho" });
  });
  it("the connect-time guard still refuses a private lookup on the success path", async () => {
    await expect(pinnedFetch("https://www.exemplo.example.org/ok", {}, { lookupImpl: async () => [{ address: "10.0.0.5", family: 4 }], requestImpl } as never).then((r) => r.text())).rejects.toThrow();
  });
});

describe("issue 6: common date forms", () => {
  it("dd.mm.yyyy", () => expect(valueInQuote("dataProva", "2026-06-07", "Prova em 07.06.2026")).toBe(true));
  it("'7 e 8 de junho de 2026' confirms both ends of a range", () => {
    expect(valueInQuote("dataProva", { de: "2026-06-07", ate: "2026-06-08" }, "Provas em 7 e 8 de junho de 2026")).toBe(true);
  });
  it("'7 e 8 de junho' does not confirm day 9", () => expect(valueInQuote("dataProva", "2026-06-09", "Provas em 7 e 8 de junho de 2026")).toBe(false));
});
