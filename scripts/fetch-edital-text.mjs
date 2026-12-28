#!/usr/bin/env node
// Deterministic download of official edital documents (PDF or HTML) to plain text.
// Runs WITHOUT the model and WITHOUT AWS credentials. The model never browses: it only reads the text files
// this script writes (Kiro's web_fetch cannot read PDF, and a hostile document must not drive tools).
//
// Usage: node scripts/fetch-edital-text.mjs <candidates.json> <out-dir> [published-editais.json]
//   candidates.json        collector output ({editais:[...]} or a bare array), items have urlOriginal
//   out-dir                receives edital-text/<key>.txt, edital-text/manifest.json and extractions/<key>.json
//                          (a failure stub for documents that can never be read, so retries are bounded)
//   published-editais.json optional, the site's current editais.json: decides what is already extracted
//                          and how many attempts were used
// Env: SITE_URL (optional, public site base URL) is used by the workflow to download the published file.
//
// <key> is sha256(urlOriginal) first 32 hex chars (documentKey in src/core/extraction.ts); the ingest maps it back.
//
// Rules: https only, host on taxonomy/allowed-hosts.json at every redirect hop, robots.txt of the host respected
// for user agent ConcursosRadarBot, 30 s timeout, 15 MB cap, content type PDF or HTML only, at most
// MAX_PER_RUN documents per run, 3 attempts per edital (tracked on the published item).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const USER_AGENT = "ConcursosRadarBot/1.0";
export const ROBOT_TOKEN = "ConcursosRadarBot";
export const MAX_PER_RUN = 20;
export const MAX_ATTEMPTS = 3;
export const MAX_BYTES = 15 * 1024 * 1024;
export const MAX_CHARS = 120_000;
export const TIMEOUT_MS = 30_000;
export const MAX_REDIRECTS = 5;
const MIN_TEXT_CHARS = 200;

const allowedPath = new URL("../taxonomy/allowed-hosts.json", import.meta.url);

/** Same rule as isAllowedUrl in src/core/allowlist.ts (a test keeps the two in sync). */
export function isAllowedUrl(raw, allowed = JSON.parse(readFileSync(allowedPath, "utf8"))) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "" || host.includes(":") || host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const matches = (d) => host === d || host.endsWith(`.${d}`);
  return allowed.suffixes.some(matches) || allowed.hosts.some(matches);
}

/**
 * Public https URL for the web search sources (any site, not only the edital allowlist): https, no credentials,
 * no port, a real domain name (no IP literal, no localhost, no internal or local names).
 */
export function isPublicHttpsUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "" || host.includes(":") || host.startsWith("[") || isIP(host) !== 0 || /^[\d.]+$/.test(host)) return false;
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|intranet|lan|home|corp|test|invalid)$/.test(host)) return false;
  return true;
}

/** True for loopback, private, link-local, CGNAT, multicast and unspecified addresses (v4 and v6). */
export function isPrivateAddress(addr) {
  const a = String(addr).toLowerCase();
  if (isIP(a) === 4) {
    const [x, y] = a.split(".").map(Number);
    return x === 0 || x === 10 || x === 127 || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 192 && y === 0) || (x === 198 && (y === 18 || y === 19)) || x >= 224;
  }
  if (isIP(a) === 6) {
    if (a === "::" || a === "::1" || a.startsWith("fe8") || a.startsWith("fe9") || a.startsWith("fea") || a.startsWith("feb") || /^f[cd]/.test(a) || a.startsWith("ff")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  return true;
}

async function resolvesPublic(host, resolveImpl) {
  try {
    const list = await resolveImpl(host);
    return list.length > 0 && list.every((r) => !isPrivateAddress(r.address));
  } catch {
    return false;
  }
}

export function documentKey(url) {
  return createHash("sha256").update(url).digest("hex").slice(0, 32);
}

/** Same rule as needsExtraction in src/core/extraction.ts. */
export function needsExtraction(e) {
  if ((e.extracaoTentativas ?? 0) >= MAX_ATTEMPTS) return false;
  return e.extracaoStatus === undefined || e.extracaoStatus === "pendente" || e.extracaoStatus === "nao_extraido";
}

function listOf(json) {
  const list = Array.isArray(json) ? json : json?.editais;
  return Array.isArray(list) ? list.filter((x) => x && typeof x === "object" && typeof x.urlOriginal === "string") : [];
}

/**
 * Pick up to `limit` documents. Published items that already have a good extraction (or used all attempts) are skipped.
 * Never attempted first, then the oldest collected first.
 */
export function selectCandidates(candidates, published, limit = MAX_PER_RUN) {
  const byKey = new Map();
  for (const p of published) byKey.set(documentKey(p.urlOriginal), p);
  const chosen = new Map();
  for (const c of [...published, ...candidates]) {
    const key = documentKey(c.urlOriginal);
    if (chosen.has(key)) continue;
    const known = byKey.get(key);
    if (known && !needsExtraction(known)) continue;
    chosen.set(key, { key, url: c.urlOriginal, attempts: known?.extracaoTentativas ?? 0, coletadoEm: String(known?.coletadoEm ?? c.coletadoEm ?? "") });
  }
  return [...chosen.values()]
    .sort((a, b) => (a.attempts === 0 ? 0 : 1) - (b.attempts === 0 ? 0 : 1) || a.coletadoEm.localeCompare(b.coletadoEm) || a.key.localeCompare(b.key))
    .slice(0, limit);
}

/** robots.txt: longest matching rule wins, Allow wins ties (RFC 9309). Groups for our token beat the "*" group. */
export function robotsAllows(robotsTxt, path, token = ROBOT_TOKEN) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const lineRaw of robotsTxt.split(/\r?\n/)) {
    const line = lineRaw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === "user-agent") {
      if (!lastWasAgent || !cur) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (field === "allow" || field === "disallow")) cur.rules.push({ allow: field === "allow", pattern: value });
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && token.toLowerCase().includes(a)));
  const use = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes("*"));
  let best = null;
  for (const g of use) {
    for (const r of g.rules) {
      if (r.pattern === "") continue;
      const re = new RegExp(`^${r.pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")}`);
      if (!re.test(path)) continue;
      const len = r.pattern.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
    }
  }
  return best ? best.allow : true;
}

async function timedFetch(url, fetchImpl) {
  return fetchImpl(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "user-agent": USER_AGENT, accept: "application/pdf,text/html;q=0.9,*/*;q=0.1" },
  });
}

async function robotsOk(url, cache, fetchImpl) {
  const u = new URL(url);
  const origin = u.origin;
  if (!cache.has(origin)) {
    let verdict;
    try {
      const res = await timedFetch(`${origin}/robots.txt`, fetchImpl);
      if (res.status >= 200 && res.status < 300) verdict = { text: (await res.text()).slice(0, 500_000) };
      else if (res.status >= 400 && res.status < 500) verdict = { text: "" }; // no robots.txt: no restrictions
      else verdict = { unavailable: true }; // 5xx and redirects: assume disallowed
    } catch {
      verdict = { unavailable: true };
    }
    cache.set(origin, verdict);
  }
  const v = cache.get(origin);
  if (v.unavailable) return { ok: false, reason: "robots_indisponivel" };
  return robotsAllows(v.text, u.pathname + u.search) ? { ok: true } : { ok: false, reason: "robots" };
}

async function readCapped(res) {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return null;
  const chunks = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Small tag stripper: scripts, styles and comments go, entities for the common cases are decoded. */
export function htmlToText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|br|table)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** pdftotext -layout; pages are separated by form feed, which becomes a visible page marker. */
export function pdfToText(buf) {
  const dir = mkdtempSync(join(tmpdir(), "edital-pdf-"));
  try {
    const file = join(dir, "doc.pdf");
    writeFileSync(file, buf);
    const r = spawnSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8", maxBuffer: 200 * 1024 * 1024, timeout: TIMEOUT_MS * 2 });
    if (r.error && r.error.code === "ENOENT") return { error: "sem_pdftotext" };
    if (r.status !== 0) return { error: "pdf_ilegivel" };
    const pages = r.stdout.split("\f");
    const text = pages.map((p, i) => `[[pagina ${i + 1}]]\n${p.trim()}`).filter((p, i) => i < pages.length - 1 || p.length > 20).join("\n\n");
    return { text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Download one document. Returns {text} or {reason}. Never throws. */
export async function fetchDocument(url, { fetchImpl = fetch, robotsCache = new Map(), allowed, publicHttps = false, resolveImpl = (h) => lookup(h, { all: true }) } = {}) {
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      // publicHttps (web search sources): any public https site instead of the edital allowlist, checked at every hop,
      // including that the name does not resolve to a private address.
      const hostOk = publicHttps ? isPublicHttpsUrl(current) && (await resolvesPublic(new URL(current).hostname, resolveImpl)) : isAllowedUrl(current, allowed);
      if (!hostOk) return { reason: hop === 0 ? "host" : "redirect_host" };
      const robots = await robotsOk(current, robotsCache, fetchImpl);
      if (!robots.ok) return { reason: robots.reason };
      const res = await timedFetch(current, fetchImpl);
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { reason: "http_redirect" };
        current = new URL(loc, current).toString();
        continue;
      }
      if (res.status !== 200) return { reason: `http_${res.status}` };
      const buf = await readCapped(res);
      if (!buf) return { reason: "tamanho" };
      const ct = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const isPdf = ct === "application/pdf" || (ct === "application/octet-stream" && buf.subarray(0, 5).toString("latin1") === "%PDF-");
      const isHtml = ct === "text/html" || ct === "application/xhtml+xml";
      if (!isPdf && !isHtml) return { reason: "tipo" };
      let text;
      if (isPdf) {
        const r = pdfToText(buf);
        if (r.error) return { reason: r.error };
        text = r.text;
      } else {
        text = htmlToText(buf.toString("utf8"));
      }
      if (text.replace(/\[\[pagina \d+\]\]|\s/g, "").length < MIN_TEXT_CHARS) return { reason: "sem_texto" };
      return { text: text.slice(0, MAX_CHARS) };
    }
    return { reason: "redirects" };
  } catch (err) {
    return { reason: err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "erro_rede" };
  }
}

/** Environment problems must not burn an edital's attempts. */
const NO_STUB = new Set(["sem_pdftotext"]);

export async function run({ candidatesFile, outDir, publishedFile, fetchImpl = fetch, allowed } = {}) {
  const read = (f) => {
    try {
      return listOf(JSON.parse(readFileSync(f, "utf8")));
    } catch {
      return [];
    }
  };
  const candidates = read(candidatesFile);
  const published = publishedFile ? read(publishedFile) : [];
  const picked = selectCandidates(candidates.filter((c) => isAllowedUrl(c.urlOriginal, allowed)), published.filter((c) => isAllowedUrl(c.urlOriginal, allowed)));
  const textDir = join(outDir, "edital-text");
  const stubDir = join(outDir, "extractions");
  mkdirSync(textDir, { recursive: true });
  mkdirSync(stubDir, { recursive: true });
  const robotsCache = new Map();
  const manifest = [];
  for (const c of picked) {
    const r = await fetchDocument(c.url, { fetchImpl, robotsCache, allowed });
    if (r.text !== undefined) {
      writeFileSync(join(textDir, `${c.key}.txt`), r.text);
      manifest.push({ id: c.key, url: c.url, status: "ok", bytes: Buffer.byteLength(r.text), reason: "" });
    } else {
      manifest.push({ id: c.key, url: c.url, status: "skipped", bytes: 0, reason: r.reason });
      if (!NO_STUB.has(r.reason)) writeFileSync(join(stubDir, `${c.key}.json`), JSON.stringify({ id: c.key, falha: r.reason }));
    }
  }
  writeFileSync(join(textDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [candidatesFile, outDir, publishedFile] = process.argv.slice(2);
  if (!candidatesFile || !outDir) {
    console.error("usage: node scripts/fetch-edital-text.mjs <candidates.json> <out-dir> [published-editais.json]");
    process.exit(2);
  }
  const manifest = await run({ candidatesFile, outDir, publishedFile });
  const ok = manifest.filter((m) => m.status === "ok").length;
  console.log(`edital text: ${ok} downloaded, ${manifest.length - ok} skipped (see ${outDir}/edital-text/manifest.json)`);
}
