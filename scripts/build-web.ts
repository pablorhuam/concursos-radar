import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { buildSampleData } from "./build-sample-data.js";

/**
 * Builds the static site into dist/web. Published data (editais.json, meta.json) lives in S3, not in
 * the bundle, so nothing sample is copied unless --with-sample is passed (used for previews only).
 */
const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "dist/web");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [resolve(root, "web/app.ts")],
  outfile: resolve(out, "app.js"),
  bundle: true,
  format: "esm",
  target: ["safari15", "chrome100"],
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});

for (const f of ["index.html", "privacidade.html", "styles.css", "favicon.svg", "apple-touch-icon.png"]) {
  cpSync(resolve(root, "web", f), resolve(out, f));
}

if (process.argv.includes("--with-sample")) {
  const { editais, meta } = buildSampleData(new Date());
  writeFileSync(resolve(out, "editais.json"), JSON.stringify({ editais }, null, 2));
  writeFileSync(resolve(out, "meta.json"), JSON.stringify(meta, null, 2));
  console.log("sample data included (meta.sample=true)");
}
console.log(`web built into ${out}`);
