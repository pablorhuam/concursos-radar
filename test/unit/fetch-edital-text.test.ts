import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isAllowedUrl as coreAllowed } from "../../src/core/allowlist.js";
import { MAX_ATTEMPTS as CORE_MAX, documentKey as coreKey, needsExtraction as coreNeeds } from "../../src/core/extraction.js";
import {
  MAX_ATTEMPTS, MAX_PER_RUN, documentKey, fetchDocument, htmlToText, isAllowedUrl, needsExtraction, robotsAllows, run, selectCandidates,
} from "../../scripts/fetch-edital-text.mjs";

/** A real local HTTP server plays the official site; the fetch implementation maps https://www.gov.br/... onto it. */
let server: Server;
let base: string;
const hits: string[] = [];
let routes: Record<string, { status?: number; type?: string; body?: string | Buffer; location?: string }> = {};
const PAGE = `<html><head><title>x</title><style>.a{color:red}</style><script>alert(1)</script></head><body><h1>Edital 01/2025</h1><p>Inscricoes ate 31/07/2025. ${"Texto do edital com informacoes uteis. ".repeat(20)}</p><!-- IGNORE ME --></body></html>`;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    const r = routes[path];
    if (!r) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(r.status ?? 200, { ...(r.type ? { "content-type": r.type } : {}), ...(r.location ? { location: r.location } : {}) });
    res.end(r.body ?? "");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => {
  hits.length = 0;
  routes = { "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /privado/\n" } };
});

const mapped: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(input));
  return fetch(`${base}${u.pathname}${u.search}`, init);
}) as typeof fetch;

const URL_OK = "https://www.gov.br/concurso/edital.html";

describe("fetchDocument", () => {
  it("reads HTML to plain text without scripts, styles and comments", async () => {
    routes["/concurso/edital.html"] = { type: "text/html; charset=utf-8", body: PAGE };
    const r = await fetchDocument(URL_OK, { fetchImpl: mapped });
    expect(r.reason).toBeUndefined();
    expect(r.text).toContain("Edital 01/2025");
    expect(r.text).toContain("Inscricoes ate 31/07/2025");
    expect(r.text).not.toMatch(/alert|color:red|IGNORE ME|<p>/);
  });

  it("robots.txt: a disallowed path is skipped with reason robots and the document is never requested", async () => {
    routes["/privado/edital.html"] = { type: "text/html", body: PAGE };
    const r = await fetchDocument("https://www.gov.br/privado/edital.html", { fetchImpl: mapped });
    expect(r).toEqual({ reason: "robots" });
    expect(hits).toEqual(["/robots.txt"]);
  });

  it("robots.txt: server error means disallowed, missing robots.txt means allowed", async () => {
    routes["/robots.txt"] = { status: 503 };
    routes["/a.html"] = { type: "text/html", body: PAGE };
    expect(await fetchDocument("https://www.gov.br/a.html", { fetchImpl: mapped })).toEqual({ reason: "robots_indisponivel" });
    delete routes["/robots.txt"];
    expect((await fetchDocument("https://www.gov.br/a.html", { fetchImpl: mapped })).text).toContain("Edital 01/2025");
  });

  it("refuses a host outside the allowlist and plain http, without any request", async () => {
    expect(await fetchDocument("https://evil.example/edital.pdf", { fetchImpl: mapped })).toEqual({ reason: "host" });
    expect(await fetchDocument("http://www.gov.br/edital.pdf", { fetchImpl: mapped })).toEqual({ reason: "host" });
    expect(hits).toEqual([]);
  });

  it("a redirect to a non-allowlisted host is refused before it is followed; an allowed redirect is followed", async () => {
    routes["/go-evil"] = { status: 302, location: "https://evil.example/steal" };
    routes["/go-ok"] = { status: 301, location: "/concurso/edital.html" };
    routes["/concurso/edital.html"] = { type: "text/html", body: PAGE };
    expect(await fetchDocument("https://www.gov.br/go-evil", { fetchImpl: mapped })).toEqual({ reason: "redirect_host" });
    expect(hits).not.toContain("/steal");
    expect((await fetchDocument("https://www.gov.br/go-ok", { fetchImpl: mapped })).text).toContain("Edital 01/2025");
  });

  it("a redirect loop ends with reason redirects", async () => {
    routes["/loop"] = { status: 302, location: "/loop" };
    expect(await fetchDocument("https://www.gov.br/loop", { fetchImpl: mapped })).toEqual({ reason: "redirects" });
  });

  it("an oversized body (over 15 MB) is refused with reason tamanho", async () => {
    routes["/big.pdf"] = { type: "application/pdf", body: Buffer.alloc(15 * 1024 * 1024 + 10, 65) };
    expect(await fetchDocument("https://www.gov.br/big.pdf", { fetchImpl: mapped })).toEqual({ reason: "tamanho" });
  });

  it("only PDF and HTML are read; HTTP errors and network errors carry a reason", async () => {
    routes["/i.png"] = { type: "image/png", body: "x" };
    expect(await fetchDocument("https://www.gov.br/i.png", { fetchImpl: mapped })).toEqual({ reason: "tipo" });
    expect(await fetchDocument("https://www.gov.br/missing", { fetchImpl: mapped })).toEqual({ reason: "http_404" });
    const failing = (err: Error): typeof fetch => (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/robots.txt")) return mapped(input, init);
      throw err;
    }) as typeof fetch;
    expect(await fetchDocument(URL_OK, { fetchImpl: failing(new TypeError("network")) })).toEqual({ reason: "erro_rede" });
    expect(await fetchDocument(URL_OK, { fetchImpl: failing(Object.assign(new Error("t"), { name: "TimeoutError" })) })).toEqual({ reason: "timeout" });
    // robots.txt itself unreachable: assume disallowed
    const down = (async () => { throw new TypeError("network"); }) as unknown as typeof fetch;
    expect(await fetchDocument(URL_OK, { fetchImpl: down })).toEqual({ reason: "robots_indisponivel" });
  });

  it("a page with almost no text is sem_texto", async () => {
    routes["/vazio.html"] = { type: "text/html", body: "<html><body><p>oi</p></body></html>" };
    expect(await fetchDocument("https://www.gov.br/vazio.html", { fetchImpl: mapped })).toEqual({ reason: "sem_texto" });
  });

  describe("PDF through pdftotext (stubbed on PATH)", () => {
    const savedPath = process.env["PATH"];
    let bin: string;
    const stub = (body: string) => {
      bin = mkdtempSync(join(tmpdir(), "fake-pdftotext-"));
      const f = join(bin, "pdftotext");
      writeFileSync(f, `#!/bin/sh\n${body}\n`);
      chmodSync(f, 0o755);
      process.env["PATH"] = `${bin}:${savedPath}`;
    };
    const restore = () => { process.env["PATH"] = savedPath; rmSync(bin, { recursive: true, force: true }); };
    const pdf = Buffer.from("%PDF-1.4 fake");

    it("converts pages with markers, also for octet-stream bodies that start with %PDF-", async () => {
      stub(`printf 'Pagina um. ${"Conteudo do edital. ".repeat(10)}\\fPagina dois. Taxa de inscricao R$ 80,00. ${"Mais conteudo. ".repeat(10)}\\f'`);
      try {
        routes["/e.pdf"] = { type: "application/pdf", body: pdf };
        routes["/e2"] = { type: "application/octet-stream", body: pdf };
        for (const p of ["/e.pdf", "/e2"]) {
          const r = await fetchDocument(`https://www.gov.br${p}`, { fetchImpl: mapped });
          expect(r.text).toContain("[[pagina 1]]");
          expect(r.text).toContain("[[pagina 2]]");
          expect(r.text).toContain("Taxa de inscricao R$ 80,00");
        }
      } finally { restore(); }
    });

    it("a scanned PDF (no text) is sem_texto; a corrupt one is pdf_ilegivel", async () => {
      stub("printf '\\f\\f'");
      try {
        routes["/scan.pdf"] = { type: "application/pdf", body: pdf };
        expect(await fetchDocument("https://www.gov.br/scan.pdf", { fetchImpl: mapped })).toEqual({ reason: "sem_texto" });
      } finally { restore(); }
      stub("exit 1");
      try {
        expect(await fetchDocument("https://www.gov.br/scan.pdf", { fetchImpl: mapped })).toEqual({ reason: "pdf_ilegivel" });
      } finally { restore(); }
    });

    it("without pdftotext it reports sem_pdftotext instead of failing", async () => {
      const empty = mkdtempSync(join(tmpdir(), "no-pdftotext-"));
      process.env["PATH"] = empty;
      try {
        routes["/e.pdf"] = { type: "application/pdf", body: pdf };
        expect(await fetchDocument("https://www.gov.br/e.pdf", { fetchImpl: mapped })).toEqual({ reason: "sem_pdftotext" });
      } finally { process.env["PATH"] = savedPath; rmSync(empty, { recursive: true, force: true }); }
    });

    it("truncates to 120000 characters", async () => {
      stub(`head -c 300000 /dev/zero | tr '\\0' 'a'`);
      try {
        routes["/e.pdf"] = { type: "application/pdf", body: pdf };
        const r = await fetchDocument("https://www.gov.br/e.pdf", { fetchImpl: mapped });
        expect(r.text?.length).toBe(120_000);
      } finally { restore(); }
    });
  });
});

describe("robotsAllows", () => {
  it("applies the group for our agent over *, longest rule wins, Allow wins ties, wildcards and $", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: ConcursosRadarBot\nDisallow: /privado\nAllow: /privado/publico\nDisallow: /*.zip$\n";
    expect(robotsAllows(txt, "/edital.pdf")).toBe(true);
    expect(robotsAllows(txt, "/privado/x")).toBe(false);
    expect(robotsAllows(txt, "/privado/publico/x")).toBe(true);
    expect(robotsAllows(txt, "/a/b.zip")).toBe(false);
    expect(robotsAllows(txt, "/a/b.zip.pdf")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow: /\n", "/x")).toBe(false);
    expect(robotsAllows("", "/x")).toBe(true);
  });
});

describe("htmlToText", () => {
  it("strips tags and decodes common entities", () => {
    expect(htmlToText("<p>a &amp; b&nbsp;c</p><script>x()</script><p>d</p>")).toBe("a & b c\nd");
  });
});

describe("selectCandidates", () => {
  const mk = (n: number, over: Record<string, unknown> = {}) => ({ urlOriginal: `https://www.gov.br/e/${n}`, coletadoEm: `2025-06-${String(10 + (n % 15)).padStart(2, "0")}T00:00:00Z`, ...over });

  it("takes at most MAX_PER_RUN, skips extracted and exhausted editais, never-attempted first, then oldest", () => {
    expect(MAX_PER_RUN).toBe(20);
    const candidates = Array.from({ length: 30 }, (_, i) => mk(i));
    const published = [
      mk(0, { extracaoStatus: "ok", extracaoTentativas: 1 }),
      mk(1, { extracaoStatus: "parcial", extracaoTentativas: 1 }),
      mk(2, { extracaoStatus: "nao_extraido", extracaoTentativas: 3 }),
      mk(3, { extracaoStatus: "nao_extraido", extracaoTentativas: 1 }),
      mk(50, { extracaoStatus: "nao_extraido", extracaoTentativas: 2 }),
    ];
    const picked = selectCandidates(candidates, published);
    expect(picked).toHaveLength(20);
    const urls = picked.map((p) => p.url);
    for (const skipped of [0, 1, 2]) expect(urls).not.toContain(`https://www.gov.br/e/${skipped}`);
    // never attempted (attempts 0) come before retries
    const firstRetry = picked.findIndex((p) => p.attempts > 0);
    expect(picked.slice(0, firstRetry === -1 ? 20 : firstRetry).every((p) => p.attempts === 0)).toBe(true);
    // published editais that still need work are candidates even when the collector did not return them
    expect(selectCandidates([], published).map((p) => p.url).sort()).toEqual(["https://www.gov.br/e/3", "https://www.gov.br/e/50"]);
  });
});

describe("parity with the core module (the script cannot import TypeScript on every runner)", () => {
  it("isAllowedUrl", () => {
    for (const u of [
      "https://www.gov.br/a", "https://gov.br.evil.com/a", "https://evilgov.br/a", "http://www.gov.br/a", "https://user@www.gov.br/a", "https://www.gov.br:8443/a",
      "https://127.0.0.1/a", "https://[::1]/a", "https://www.cebraspe.org.br/x.pdf", "https://cebraspe.org.br.evil.com/", "https://x.jus.br/", "not a url", "https://www.gov.br./a",
    ]) expect(isAllowedUrl(u), u).toBe(coreAllowed(u));
  });
  it("documentKey, needsExtraction and the attempt budget", () => {
    expect(documentKey(URL_OK)).toBe(coreKey(URL_OK));
    expect(MAX_ATTEMPTS).toBe(CORE_MAX);
    for (const status of [undefined, "ok", "parcial", "nao_extraido", "pendente"] as const) {
      for (const extracaoTentativas of [undefined, 0, 2, 3, 4]) {
        const e = { extracaoStatus: status, extracaoTentativas, extraidoEm: undefined, coletadoEm: "2025-06-10T00:00:00Z" };
        expect(needsExtraction(e), `${status}/${extracaoTentativas}`).toBe(coreNeeds(e));
      }
    }
  });
});

describe("run (whole script logic)", () => {
  it("writes text files, a manifest and failure stubs; sem_pdftotext writes no stub (environment, not the document)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-run-"));
    try {
      routes["/ok.html"] = { type: "text/html", body: PAGE };
      routes["/privado/x.html"] = { type: "text/html", body: PAGE };
      const empty = mkdtempSync(join(tmpdir(), "no-pdftotext-"));
      routes["/e.pdf"] = { type: "application/pdf", body: Buffer.from("%PDF-1.4") };
      const cand = join(dir, "cand.json");
      writeFileSync(cand, JSON.stringify({ editais: [
        { urlOriginal: "https://www.gov.br/ok.html" },
        { urlOriginal: "https://www.gov.br/privado/x.html" },
        { urlOriginal: "https://evil.example/e.html" },
        { urlOriginal: "https://www.gov.br/e.pdf" },
      ] }));
      const saved = process.env["PATH"];
      process.env["PATH"] = empty;
      let manifest;
      try {
        manifest = await run({ candidatesFile: cand, outDir: dir, fetchImpl: mapped });
      } finally { process.env["PATH"] = saved; rmSync(empty, { recursive: true, force: true }); }
      const by = Object.fromEntries(manifest.map((m) => [m.url, m]));
      expect(by["https://www.gov.br/ok.html"]).toMatchObject({ status: "ok" });
      expect(by["https://www.gov.br/privado/x.html"]).toMatchObject({ status: "skipped", reason: "robots" });
      expect(by["https://www.gov.br/e.pdf"]).toMatchObject({ status: "skipped", reason: "sem_pdftotext" });
      expect(by["https://evil.example/e.html"]).toBeUndefined(); // filtered before any request
      const okKey = documentKey("https://www.gov.br/ok.html");
      expect(readFileSync(join(dir, "edital-text", `${okKey}.txt`), "utf8")).toContain("Edital 01/2025");
      const robotsKey = documentKey("https://www.gov.br/privado/x.html");
      expect(JSON.parse(readFileSync(join(dir, "extractions", `${robotsKey}.json`), "utf8"))).toEqual({ id: robotsKey, falha: "robots" });
      expect(existsSync(join(dir, "extractions", `${documentKey("https://www.gov.br/e.pdf")}.json`))).toBe(false);
      expect(JSON.parse(readFileSync(join(dir, "edital-text", "manifest.json"), "utf8"))).toHaveLength(3);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("missing or malformed input files mean no candidates, not a crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-run-"));
    try {
      mkdirSync(dir, { recursive: true });
      expect(await run({ candidatesFile: join(dir, "nope.json"), outDir: dir, fetchImpl: mapped })).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
