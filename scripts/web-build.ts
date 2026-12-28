import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");

export interface WebBuild {
  buildId: string;
  js: string;
  css: string;
}

/**
 * Identifier of this build. CI sets BUILD_ID (short sha of the pushed commit); locally it is the short sha of HEAD.
 * It is written into the HTML (<meta name="build">) and into the bundle, so a smoke test can tell which build a URL serves.
 */
export function resolveBuildId(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env["BUILD_ID"]?.trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "dev";
  }
}

const contentHash = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex").slice(0, 10);

/**
 * Builds the static site into `out`. JS and CSS get a content hash in the name and index.html/privacidade.html point at
 * those names, so a browser can cache them for a year and still never run an old bundle after a deploy.
 * `app.js` and `styles.css` stay as tiny no-cache shims that forward to the hashed files, for pages that an old
 * client still has cached.
 */
export async function buildWeb(out: string, buildId: string): Promise<WebBuild> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const bundle = await build({
    entryPoints: [resolve(root, "web/app.ts")],
    write: false,
    outfile: resolve(out, "app.js"),
    bundle: true,
    format: "esm",
    target: ["safari15", "chrome100"],
    minify: true,
    legalComments: "none",
    define: { __BUILD_ID__: JSON.stringify(buildId) },
    logLevel: "warning",
  });
  const jsBytes = bundle.outputFiles[0]!.contents;
  const js = `app.${contentHash(jsBytes)}.js`;
  writeFileSync(resolve(out, js), jsBytes);

  const cssText = readFileSync(resolve(root, "web/styles.css"), "utf8");
  const css = `styles.${contentHash(cssText)}.css`;
  writeFileSync(resolve(out, css), cssText);

  writeFileSync(resolve(out, "app.js"), `import "./${js}";\n`);
  writeFileSync(resolve(out, "styles.css"), `@import url("${css}");\n`);

  for (const f of ["index.html", "privacidade.html"]) {
    let html = readFileSync(resolve(root, "web", f), "utf8");
    html = html.replace('href="styles.css"', `href="${css}"`).replace('src="app.js"', `src="${js}"`);
    html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="build" content="${buildId}">`);
    writeFileSync(resolve(out, f), html);
  }
  for (const f of ["favicon.svg", "apple-touch-icon.png"]) cpSync(resolve(root, "web", f), resolve(out, f));
  return { buildId, js, css };
}
