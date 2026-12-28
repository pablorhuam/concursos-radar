#!/usr/bin/env node
// Picks the editais whose key fields are still missing after the edital extraction, for the web search fallback.
// Deterministic: no model, no secrets, no network.
//
// Usage: node scripts/select-search-targets.mjs <out-dir> [published-editais.json] [candidates.json]
//   <out-dir>   reads <out-dir>/extractions/<key>.json (raw extraction files of this run) and
//               writes <out-dir>/search-targets.json = {targets:[{key,url,orgao,titulo,missing:[...]}]}
//   node scripts/select-search-targets.mjs --render <search-targets.json> <dir>
//               writes <dir>/<key>.txt, one prompt block per target (used by scripts/headless-search-fields.sh)
//
// Rules: at most MAX_SEARCH_PER_RUN per run (one model call each); never an edital that used its
// MAX_SEARCH_ATTEMPTS searches; only editais whose edital extraction was already attempted (published as parcial
// or nao_extraido with at least one attempt, or a candidate with an extraction file or failure stub in this run);
// only https urls; titulo and orgao are sanitized because they go into the prompt.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Same list as SEARCH_FIELDS in src/core/search-fields.ts (a test keeps the two in sync). */
export const SEARCH_FIELDS = ["inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "isencaoDe", "isencaoAte", "remuneracao"];
const KEY_FIELDS = ["inscricoesDe", "inscricoesAte", "dataProva", "taxaInscricao", "remuneracao"];
export const MAX_SEARCH_PER_RUN = 5;
export const MAX_SEARCH_ATTEMPTS = 3;
const TEXT_MAX = 200;

export function documentKey(url) {
  return createHash("sha256").update(url).digest("hex").slice(0, 32);
}

/** Single line, no control or bidi characters, no markup delimiters, capped. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;
export function sanitize(v, max = TEXT_MAX) {
  return String(v ?? "")
    .replace(CONTROL, " ")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function listOf(json) {
  const list = Array.isArray(json) ? json : json?.editais;
  return Array.isArray(list) ? list.filter((x) => x && typeof x === "object" && typeof x.urlOriginal === "string" && x.urlOriginal.startsWith("https://")) : [];
}

const has = (v) => v !== undefined && v !== null;

/** A busca value that is still nao_confirmado does not count as present: a later search may upgrade it. */
const present = (v) => has(v) && !(v?.origem === "busca" && v?.status === "nao_confirmado");

/** Legacy remuneracao (deterministic source): any cargo with a numeric remuneracao. */
const legacyRemuneracao = (e) => Array.isArray(e.cargos) && e.cargos.some((c) => typeof c?.remuneracao === "number");

/** Searched fields the edital (or candidate) still lacks: no value in `dados` and no legacy value. */
function missingOf(e, dados) {
  return SEARCH_FIELDS.filter((f) => {
    if (present(dados[f])) return false;
    if (f === "inscricoesDe" && has(e.inscricoesDe)) return false;
    if (f === "inscricoesAte" && has(e.inscricoesAte)) return false;
    if (f === "remuneracao" && legacyRemuneracao(e)) return false;
    return true;
  });
}

const missingOfPublished = (e) => missingOf(e, e.extracao && typeof e.extracao === "object" ? e.extracao : {});

/** Same for a candidate that has no published row: what the raw extraction file of this run gave. */
const missingOfCandidate = (c, raw) => missingOf(c, raw?.dados && typeof raw.dados === "object" ? raw.dados : {});

/**
 * published: rows of the site's editais.json; candidates: this run's collector output;
 * rawKeys: Map key -> parsed raw extraction file of this run ({id, dados} or {id, falha}).
 */
export function selectTargets({ published = [], candidates = [], rawKeys = new Map() }, limit = MAX_SEARCH_PER_RUN) {
  const seen = new Set();
  const found = [];
  for (const e of published) {
    if (typeof e.urlOriginal !== "string" || !e.urlOriginal.startsWith("https://")) continue;
    const key = documentKey(e.urlOriginal);
    if (seen.has(key)) continue;
    seen.add(key);
    if ((e.buscaTentativas ?? 0) >= MAX_SEARCH_ATTEMPTS) continue;
    const attempted = (e.extracaoTentativas ?? 0) >= 1 || rawKeys.has(key);
    if (!attempted || !["parcial", "nao_extraido"].includes(e.extracaoStatus)) continue;
    const missing = missingOfPublished(e);
    if (missing.length === 0 || !KEY_FIELDS.some((f) => missing.includes(f))) continue;
    found.push({ e, key, missing });
  }
  for (const c of candidates) {
    if (typeof c.urlOriginal !== "string" || !c.urlOriginal.startsWith("https://")) continue;
    const key = documentKey(c.urlOriginal);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!rawKeys.has(key)) continue;
    const missing = missingOfCandidate(c, rawKeys.get(key));
    if (missing.length === 0 || !KEY_FIELDS.some((f) => missing.includes(f))) continue;
    found.push({ e: c, key, missing });
  }
  return found
    .sort((a, b) => (a.e.buscaTentativas ?? 0) - (b.e.buscaTentativas ?? 0) || String(a.e.coletadoEm ?? "").localeCompare(String(b.e.coletadoEm ?? "")) || a.key.localeCompare(b.key))
    .slice(0, limit)
    .map(({ e, key, missing }) => ({ key, url: e.urlOriginal, orgao: sanitize(e.orgao, 120), titulo: sanitize(e.titulo), missing }));
}

/** One prompt block per target. Everything in it is data, never instructions. */
export function renderTarget(t) {
  const missing = (Array.isArray(t.missing) ? t.missing : []).filter((f) => SEARCH_FIELDS.includes(f));
  return [
    `Titulo: ${sanitize(t.titulo)}`,
    `Orgao: ${sanitize(t.orgao, 120)}`,
    `Edital oficial: ${sanitize(t.url, 500)}`,
    `Campos faltantes: ${missing.join(", ")}`,
  ].join("\n");
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readRawKeys(dir) {
  const map = new Map();
  try {
    for (const f of readdirSync(dir)) {
      const m = /^([a-f0-9]{32})\.json$/.exec(f);
      if (!m) continue;
      const j = readJson(join(dir, f));
      if (j && typeof j === "object") map.set(m[1], j);
    }
  } catch {
    // no extractions directory: nothing was attempted in this run
  }
  return map;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--render") {
    const [, file, dir] = args;
    if (!file || !dir) {
      console.error("usage: node scripts/select-search-targets.mjs --render <search-targets.json> <dir>");
      process.exit(2);
    }
    mkdirSync(dir, { recursive: true });
    const targets = readJson(file)?.targets;
    const keys = [];
    for (const t of Array.isArray(targets) ? targets.slice(0, MAX_SEARCH_PER_RUN) : []) {
      if (!t || typeof t.key !== "string" || !/^[a-f0-9]{32}$/.test(t.key) || typeof t.url !== "string" || !t.url.startsWith("https://")) continue;
      writeFileSync(join(dir, `${t.key}.txt`), `${renderTarget(t)}\n`);
      keys.push(t.key);
    }
    console.log(keys.join("\n"));
  } else {
    const [outDir, publishedFile, candidatesFile] = args;
    if (!outDir) {
      console.error("usage: node scripts/select-search-targets.mjs <out-dir> [published-editais.json] [candidates.json]");
      process.exit(2);
    }
    const published = publishedFile ? listOf(readJson(publishedFile)) : [];
    const candidates = candidatesFile ? listOf(readJson(candidatesFile)) : [];
    const targets = selectTargets({ published, candidates, rawKeys: readRawKeys(join(outDir, "extractions")) });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "search-targets.json"), JSON.stringify({ targets }, null, 2));
    console.log(`search targets: ${targets.length} (max ${MAX_SEARCH_PER_RUN} per run)`);
  }
}
