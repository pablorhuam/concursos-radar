import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { WEB_CACHE_GROUPS } from "../infra/lib/site-stack.js";
import { buildWeb } from "../scripts/web-build.js";

/**
 * Owner-reported twice: after a deploy the browser kept running the OLD app.js (the page showed a bug that was already
 * fixed on the server). Fresh browser contexts never see this, so this spec keeps ONE context (one HTTP cache) across a
 * deploy, like a returning visitor.
 *
 * - "before": the layout the preview had (fixed names app.js/styles.css, no Cache-Control, old Last-Modified). The browser's
 *   heuristic freshness reuses the old app.js even though the page URL changed (?v=...). This reproduces the owner's bug.
 * - "after": the real build output (hashed names) served with the Cache-Control values from infra/lib/site-stack.ts.
 *   The browser runs the new build on the next visit.
 */
const globToRe = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
const cacheControlFor = (file: string): string | undefined =>
  Object.values(WEB_CACHE_GROUPS).find((g) => g.include.some((p) => globToRe(p).test(file)))?.cacheControl;
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const TEN_DAYS_AGO = new Date(Date.now() - 10 * 24 * 3600 * 1000).toUTCString();

interface Site {
  server: Server;
  url: string;
  setVersion(v: "v1" | "v2"): void;
  hits: string[];
}

async function startSite(layout: "before" | "after", dirs: Record<"v1" | "v2", { dir: string; js: string }>): Promise<Site> {
  let current: "v1" | "v2" = "v1";
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const file = path === "/" ? "index.html" : path.slice(1);
    const { dir, js } = dirs[current];
    let body: Buffer;
    let name = file;
    try {
      if (layout === "before" && file === "app.js") name = js; // old layout: the fixed name carries the bundle itself
      if (layout === "before" && file === "styles.css") name = readdirSync(dir).find((f) => /^styles\..+\.css$/.test(f)) ?? file;
      body = readFileSync(join(dir, name));
    } catch {
      res.writeHead(404).end();
      return;
    }
    if (layout === "before" && file === "index.html") {
      body = Buffer.from(body.toString("utf8").replace(/app\.[0-9a-f]{10}\.js/, "app.js").replace(/styles\.[0-9a-f]{10}\.css/, "styles.css"));
    }
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    hits.push(`${req.headers["if-none-match"] ? "revalidate" : "GET"} ${path}`);
    const headers: Record<string, string> = { "content-type": TYPES[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream", etag };
    headers["last-modified"] = TEN_DAYS_AGO; // S3 always sends it; without Cache-Control it feeds the browser's heuristic freshness
    if (layout === "after") {
      const cc = cacheControlFor(file);
      if (cc) headers["cache-control"] = cc;
    }
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, headers).end(body);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}`, setVersion: (v) => void (current = v), hits };
}

test.describe("a returning visitor's browser cache across a deploy", () => {
  let dirs: Record<"v1" | "v2", { dir: string; js: string }>;
  test.beforeAll(async () => {
    const mk = async (id: string) => {
      const dir = mkdtempSync(join(tmpdir(), `cache-${id}-`));
      const built = await buildWeb(dir, id);
      return { dir, js: built.js };
    };
    dirs = { v1: await mk("v1build"), v2: await mk("v2build") };
  });

  test("BEFORE (no Cache-Control, fixed app.js): the old bundle keeps running after the deploy (the owner's bug)", async ({ browser }) => {
    const site = await startSite("before", dirs);
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${site.url}/?v=1`);
      expect(await page.locator("html").getAttribute("data-build")).toBe("v1build");
      site.setVersion("v2"); // deploy
      await page.goto(`${site.url}/?v=2`); // a new page URL, like ?v=a92964c in the report
      expect(await page.locator("html").getAttribute("data-build"), site.hits.join("\n")).toBe("v1build");
    } finally {
      await ctx.close();
      site.server.close();
    }
  });

  test("AFTER (hashed names, no-cache pages, immutable assets): the next visit runs the new bundle", async ({ browser }) => {
    const site = await startSite("after", dirs);
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`${site.url}/`);
      expect(await page.locator("html").getAttribute("data-build")).toBe("v1build");
      await page.goto(`${site.url}/`); // warm cache, same version: the hashed JS must come from the cache
      const jsRequests = site.hits.filter((h) => h.endsWith(`/${dirs.v1.js}`));
      expect(jsRequests, `immutable asset is fetched once:\n${site.hits.join("\n")}`).toHaveLength(1);
      site.setVersion("v2"); // deploy
      await page.goto(`${site.url}/`); // no ?v= trick needed
      expect(await page.locator("html").getAttribute("data-build"), site.hits.join("\n")).toBe("v2build");
      expect(await page.locator('meta[name="build"]').getAttribute("content")).toBe("v2build");
    } finally {
      await ctx.close();
      site.server.close();
    }
  });
});
