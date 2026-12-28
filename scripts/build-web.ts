import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSampleData } from "./build-sample-data.js";
import { buildWeb, resolveBuildId } from "./web-build.js";

/**
 * Builds the static site into dist/web. Published data (editais.json, meta.json) lives in S3, not in
 * the bundle, so nothing sample is copied unless --with-sample is passed (used for previews only).
 */
const out = resolve(import.meta.dirname, "../dist/web");
const built = await buildWeb(out, resolveBuildId());

if (process.argv.includes("--with-sample")) {
  const { editais, meta } = buildSampleData(new Date());
  writeFileSync(resolve(out, "editais.json"), JSON.stringify({ editais }, null, 2));
  writeFileSync(resolve(out, "meta.json"), JSON.stringify(meta, null, 2));
  console.log("sample data included (meta.sample=true)");
}
console.log(`web built into ${out} (build ${built.buildId}: ${built.js}, ${built.css})`);
