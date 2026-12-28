#!/usr/bin/env node
// Deterministic download of the pages the web search named as sources. Runs WITHOUT the model and WITHOUT
// AWS credentials or any secret. The ingest checks each quote against the text this script writes, so the model
// never supplies the text it is checked against.
//
// Usage: node scripts/fetch-search-sources.mjs <out-dir>
//   reads  <out-dir>/searches/<key>.json  ({id, modelo, dados} written by scripts/headless-search-fields.sh)
//   writes <out-dir>/search-text/<documentKey(fonteUrl)>.txt and <out-dir>/search-text/manifest.json
//
// Rules: public https only (no IP literal, no port, no credentials, no localhost or internal names, the name must not
// resolve to a private address), checked again at every redirect hop; robots.txt of ConcursosRadarBot respected;
// same size, time and content type limits as the edital download; at most MAX_SOURCES_PER_EDITAL per edital and
// MAX_SOURCES_PER_RUN per run. A failure only goes to the manifest: this script never throws for a bad page.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { documentKey, fetchDocument, isPublicHttpsUrl } from "./fetch-edital-text.mjs";
import { SEARCH_FIELDS } from "./select-search-targets.mjs";

export const MAX_SOURCES_PER_EDITAL = 5;
export const MAX_SOURCES_PER_RUN = 25;
const URL_MAX = 500;

/** Source URLs one search file names, for the searched fields only (same rule as sourceUrlsOf in src/core/search-fields.ts). */
function sourceUrlsOf(dados) {
  if (!dados || typeof dados !== "object" || Array.isArray(dados)) return [];
  const out = new Set();
  for (const f of SEARCH_FIELDS) {
    const field = dados[f];
    const url = field && typeof field === "object" ? field.fonteUrl : undefined;
    if (typeof url === "string" && url.length <= URL_MAX && !/\s/.test(url) && isPublicHttpsUrl(url)) out.add(url);
    if (out.size >= MAX_SOURCES_PER_EDITAL) break;
  }
  return [...out];
}

export async function run({ outDir, fetchImpl, resolveImpl } = {}) {
  const searchDir = join(outDir, "searches");
  const textDir = join(outDir, "search-text");
  mkdirSync(textDir, { recursive: true });
  const urls = new Set();
  let names = [];
  try {
    names = readdirSync(searchDir).filter((f) => /^[a-f0-9]{32}\.json$/.test(f)).sort();
  } catch {
    // no search output in this run
  }
  for (const name of names) {
    try {
      const w = JSON.parse(readFileSync(join(searchDir, name), "utf8"));
      for (const u of sourceUrlsOf(w?.dados)) if (urls.size < MAX_SOURCES_PER_RUN) urls.add(u);
    } catch {
      // unreadable search file: the ingest ignores it too
    }
  }
  const robotsCache = new Map();
  const manifest = [];
  for (const url of urls) {
    const key = documentKey(url);
    const r = await fetchDocument(url, { ...(fetchImpl ? { fetchImpl } : {}), robotsCache, publicHttps: true, ...(resolveImpl ? { resolveImpl } : {}) });
    if (r.text !== undefined) {
      writeFileSync(join(textDir, `${key}.txt`), r.text);
      manifest.push({ key, url, status: "ok", bytes: Buffer.byteLength(r.text), reason: "" });
    } else {
      manifest.push({ key, url, status: "skipped", bytes: 0, reason: r.reason });
    }
  }
  writeFileSync(join(textDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [outDir] = process.argv.slice(2);
  if (!outDir) {
    console.error("usage: node scripts/fetch-search-sources.mjs <out-dir>");
    process.exit(2);
  }
  const manifest = await run({ outDir });
  const ok = manifest.filter((m) => m.status === "ok").length;
  console.log(`search sources: ${ok} downloaded, ${manifest.length - ok} skipped (see ${outDir}/search-text/manifest.json)`);
}
