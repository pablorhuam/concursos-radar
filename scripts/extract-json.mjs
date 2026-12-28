#!/usr/bin/env node
// Turns the raw stdout of one extraction call into the wrapper file the pipeline ingests.
// Usage: node scripts/extract-json.mjs <key> <model> <raw-stdout-file> <out-file>
// Exit 0 and writes {id, modelo, dados} when stdout holds one JSON object; exit 1 otherwise (nothing written).
// The content is NOT trusted or interpreted here: validation happens at ingest (src/core/extraction.ts).
import { readFileSync, writeFileSync } from "node:fs";

const MAX_BYTES = 200_000;
const [key, model, rawFile, outFile] = process.argv.slice(2);
if (!key || !model || !rawFile || !outFile || !/^[a-f0-9]{32}$/.test(key)) {
  console.error("usage: node scripts/extract-json.mjs <32-hex-key> <model> <raw-file> <out-file>");
  process.exit(2);
}
const raw = readFileSync(rawFile, "utf8");
const fenced = /```(?:json)?\s*\n([\s\S]*?)\n\s*```/.exec(raw);
const body = fenced ? fenced[1] : raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
let dados;
try {
  dados = JSON.parse(body);
} catch {
  console.error("extract-json: model output is not valid JSON");
  process.exit(1);
}
if (dados === null || typeof dados !== "object" || Array.isArray(dados)) {
  console.error("extract-json: model output is not a JSON object");
  process.exit(1);
}
const out = JSON.stringify({ id: key, modelo: model.slice(0, 60), dados });
if (Buffer.byteLength(out) > MAX_BYTES) {
  console.error("extract-json: model output too large");
  process.exit(1);
}
writeFileSync(outFile, out);
