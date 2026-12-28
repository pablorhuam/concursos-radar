import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubStack, type GithubStackProps } from "../../infra/lib/github-stack.js";
import { names, SiteStack, type SiteStackProps, type Stage } from "../../infra/lib/site-stack.js";

export function fakeWebDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "web-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html>");
  return dir;
}

/** Lambda bundling is skipped (it is exercised by `npm run synth`), so these tests stay fast. */
export function newApp(outdir?: string): App {
  return new App({ context: { "aws:cdk:bundling-stacks": [] }, ...(outdir ? { outdir } : {}) });
}

export function siteTemplate(stage: Stage, extra: Partial<SiteStackProps> = {}): Template {
  const app = newApp();
  const stack = new SiteStack(app, names(stage).stack, {
    env: { region: "us-east-1" },
    stage,
    webAssetPath: fakeWebDir(),
    ...extra,
  });
  return Template.fromStack(stack);
}

export function githubTemplate(extra: GithubStackProps = {}): Template {
  const app = newApp();
  return Template.fromStack(new GithubStack(app, "concursos-radar-github", { env: { region: "us-east-1" }, ...extra }));
}

export function synthToDir(): string {
  const outdir = mkdtempSync(join(tmpdir(), "cdkout-"));
  mkdirSync(outdir, { recursive: true });
  const app = newApp(outdir);
  for (const stage of ["preview", "prod"] as const) {
    new SiteStack(app, names(stage).stack, { env: { region: "us-east-1" }, stage, webAssetPath: fakeWebDir() });
  }
  new GithubStack(app, "concursos-radar-github", { env: { region: "us-east-1" } });
  app.synth();
  return outdir;
}
