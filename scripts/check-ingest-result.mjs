#!/usr/bin/env node
// Fails the ingest workflow step when the pipeline Lambda did not do its job.
// `aws lambda invoke` exits 0 on a function error and on a lock conflict, so the step must read the results.
// Usage: node scripts/check-ingest-result.mjs <invoke-metadata.json> <function-result.json>
//   invoke-metadata.json: what `aws lambda invoke` prints on stdout ({"StatusCode":200,"FunctionError":"Unhandled",...})
//   function-result.json: the payload the function returned (PipelineSummary or an error object)
import { readFileSync } from "node:fs";

const [metaFile, resultFile] = process.argv.slice(2);
if (!metaFile || !resultFile) {
  console.error("usage: check-ingest-result.mjs <invoke-metadata.json> <function-result.json>");
  process.exit(2);
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const meta = readJson(metaFile);
const result = readJson(resultFile);

const problems = [];
if (!meta || typeof meta !== "object") problems.push("invoke metadata is missing or not JSON");
else {
  if (meta.StatusCode !== 200) problems.push(`invoke status code ${String(meta.StatusCode)}`);
  if (meta.FunctionError) problems.push(`Lambda function error: ${String(meta.FunctionError)}`);
}
if (!result || typeof result !== "object") problems.push("function result is missing or not JSON");
else if (result.reason === "locked") problems.push("the pipeline run was locked by another run: nothing was ingested, the inbox keeps the candidates for the next ingest");
// Rule for PipelineSummary.reason (src/core/publish.ts, src/pipeline/handler.ts):
//   failure:    "locked" (nothing ingested), "total-failure" (every source failed, nothing published)
//   legitimate: "published", "partial" (some sources failed, the rest published), "no-valid-items"
//               (kept the previous data by design; the per-source status is in meta)
else if (result.reason === "total-failure") problems.push("every source failed (total-failure): nothing was published, the previous data was kept");
else if (typeof result.errorMessage === "string") problems.push(`Lambda error: ${result.errorMessage.slice(0, 200)}`);

if (problems.length > 0) {
  for (const p of problems) console.error(`::error title=ingest failed::${p}`);
  process.exit(1);
}
console.log(`ingest ok: published=${String(result.published)} reason=${String(result.reason)} total=${String(result.total)}`);
