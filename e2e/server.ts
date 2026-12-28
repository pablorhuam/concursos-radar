import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { FakeSender } from "../src/messaging/fake-sender.js";
import { handleApi } from "../src/subscriptions/api.js";
import { runDigest } from "../src/subscriptions/digest.js";
import { SubscriptionService } from "../src/subscriptions/service.js";
import { MemorySubscriptionStore, PEPPER } from "../test/helpers/subscription-fakes.js";
import { makeEditais } from "./fixtures/data.js";

/**
 * Static server for the built site (dist/web). Data files are provided per test by Playwright routes.
 *
 * /api/* is served by the REAL subscription handler (src/subscriptions/api.ts) with in-memory ports and the
 * FakeSender, so the browser exercises the actual contract, never a hand-written mock. Each test sends the header
 * `x-e2e-world: <id>.<mode>` and gets its own isolated world (store, clock, rate limits):
 * - sandbox: SUBSCRIPTION_MODE=sandbox (notice, confirmation link and fake outbox on screen)
 * - live: not sandbox, sending enabled (the FakeSender still receives it; nothing real exists in this process)
 * - closed: not sandbox, sending off (POST /api/subscribe answers 503 envio_desativado)
 * POST /__e2e/digest?... runs the real digest over the fixture editais for that world (test-only control route).
 */
const root = resolve(import.meta.dirname, "../dist/web");
const port = Number(process.env["E2E_PORT"] ?? 4173);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

type Mode = "sandbox" | "live" | "closed";
const origin = `http://127.0.0.1:${port}`;

class World {
  readonly store = new MemorySubscriptionStore();
  private offset = 0;
  readonly clock = { nowMs: () => Date.now() + this.offset };
  readonly sender = new FakeSender(this.store, () => this.clock.nowMs());
  readonly siteBaseUrl = async () => origin;
  readonly service: SubscriptionService;
  constructor(readonly mode: Mode) {
    this.service = new SubscriptionService({ store: this.store, sender: this.sender, pepper: PEPPER, clock: this.clock, siteBaseUrl: this.siteBaseUrl, sandbox: mode === "sandbox", log: () => undefined });
  }
  cfg() {
    return { sandbox: this.mode === "sandbox", sendingEnabled: this.mode === "live", siteBaseUrl: this.siteBaseUrl };
  }
}

const worlds = new Map<string, World>();
function worldFor(req: IncomingMessage): World {
  const raw = String(req.headers["x-e2e-world"] ?? "default.sandbox");
  const mode = (raw.split(".")[1] ?? "sandbox") as Mode;
  let w = worlds.get(raw);
  if (!w) {
    w = new World(["sandbox", "live", "closed"].includes(mode) ? mode : "sandbox");
    worlds.set(raw, w);
  }
  return w;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const w = worldFor(req);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  const r = await handleApi(
    { method: req.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), headers, body: req.method === "GET" ? undefined : await readBody(req), sourceIp: req.socket.remoteAddress ?? "127.0.0.1" },
    w.service,
    w.cfg(),
    () => undefined,
  );
  res.writeHead(r.status, r.headers).end(r.body);
}

createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) return api(req, res, url);
    if (url.pathname === "/__e2e/digest" && req.method === "POST") {
      const w = worldFor(req);
      const summary = await runDigest({ store: w.store, sender: w.sender, pepper: PEPPER, clock: w.clock, siteBaseUrl: w.siteBaseUrl, log: () => undefined }, makeEditais(new Date()));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(summary));
      return;
    }
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
    const file = resolve(join(root, rel === "" ? "index.html" : rel));
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  })();
}).listen(port, "127.0.0.1", () => console.log(`serving ${root} on http://127.0.0.1:${port}`));
