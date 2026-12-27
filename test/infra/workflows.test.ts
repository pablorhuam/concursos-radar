import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const dir = join(import.meta.dirname, "../../.github/workflows");
const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));
const load = (f: string) => parse(readFileSync(join(dir, f), "utf8")) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const raw = (f: string) => readFileSync(join(dir, f), "utf8");

/** Collects every key named `key` anywhere in a parsed YAML document. */
function hasKey(node: unknown, key: string): boolean {
  if (Array.isArray(node)) return node.some((n) => hasKey(n, key));
  if (node && typeof node === "object") return Object.entries(node).some(([k, v]) => k === key || hasKey(v, key));
  return false;
}

describe("workflows", () => {
  it("the four expected workflows exist and are valid YAML", () => {
    expect(files.sort()).toEqual(["ci.yml", "collect-headless.yml", "pr-review.yml", "preview-deploy.yml"]);
    for (const f of files) expect(load(f).jobs, f).toBeDefined();
  });

  it("RED/GREEN: no workflow uses continue-on-error (the checker flags a sample that does)", () => {
    for (const f of files) expect(hasKey(load(f), "continue-on-error"), f).toBe(false);
    expect(hasKey(parse("jobs:\n  a:\n    steps:\n      - run: x\n        continue-on-error: true\n"), "continue-on-error")).toBe(true);
    for (const f of files) expect(raw(f), f).not.toMatch(/continue-on-error/);
  });

  it("ci runs on pull_request and push and has lint, typecheck, tests, e2e with playwright install, synth, IaC rules and secret scan", () => {
    const ci = load("ci.yml");
    expect(Object.keys(ci["on"])).toEqual(expect.arrayContaining(["pull_request", "push"]));
    const text = raw("ci.yml");
    for (const cmd of ["npm run lint", "npm run typecheck", "npm test", "npx playwright install --with-deps chromium", "npm run test:e2e", "npm run synth", "npm run check:iac-rules", "npm run scan:secrets"]) {
      expect(text, cmd).toContain(cmd);
    }
    expect(ci["permissions"]).toEqual({ contents: "read" });
  });

  it("preview-deploy runs on feat/** pushes and pull requests, uses OIDC with the variable name only, and skips when it is unset", () => {
    const w = load("preview-deploy.yml");
    expect(w["on"].push.branches).toEqual(["feat/**"]);
    expect(w["on"]).toHaveProperty("pull_request");
    expect(w["permissions"]["id-token"]).toBe("write");
    const text = raw("preview-deploy.yml");
    expect(text).toContain("vars.AWS_PREVIEW_ROLE_ARN");
    expect(text).toContain("Preview deploy skipped");
    expect(text).toContain("cdk deploy concursos-radar-preview");
    expect(text).toContain("GITHUB_STEP_SUMMARY");
    expect(text).toContain("npm run test:preview");
    expect(text).not.toMatch(/cdk (deploy|bootstrap) concursos-radar-prod/);
  });

  it("collect-headless is dispatch-only, installs kiro-cli with the documented line, runs the script through bash and skips without KIRO_API_KEY", () => {
    const w = load("collect-headless.yml");
    expect(Object.keys(w["on"])).toEqual(["workflow_dispatch"]);
    const text = raw("collect-headless.yml");
    expect(text).toContain("curl -fsSL https://cli.kiro.dev/install | bash");
    expect(text).toContain("bash scripts/headless-collect.sh collect");
    expect(text).toContain("secrets.KIRO_API_KEY");
    expect(text).toContain("vars.AWS_COLLECT_ROLE_ARN");
    expect(text).toContain("headless skipped");
    expect(text).not.toContain("--trust-all-tools");
    expect(text).not.toMatch(/^\s*schedule:/m);
    // The skip happens before any AWS or Kiro step, so data is never touched without the key.
    expect(text.indexOf("headless skipped")).toBeLessThan(text.indexOf("configure-aws-credentials"));
    expect(text.indexOf("headless skipped")).toBeLessThan(text.indexOf("Install Kiro CLI"));
  });

  it("pr-review uses KIRO_API_KEY by name, read-only trusted tools, pull-requests: write and skips when the secret is missing", () => {
    const w = load("pr-review.yml");
    expect(w["permissions"]).toEqual({ contents: "read", "pull-requests": "write" });
    const text = raw("pr-review.yml");
    expect(text).toContain("secrets.KIRO_API_KEY");
    expect(text).toContain("--trust-tools=read_file,grep_search");
    expect(text).not.toContain("--trust-all-tools");
    expect(text).toContain("PR review skipped");
  });

  it("no workflow contains a literal secret, account id or ARN", () => {
    for (const f of files) {
      expect(raw(f), f).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
      expect(raw(f), f).not.toMatch(/arn:aws:/);
    }
  });

  it("every action is referenced with a version tag", () => {
    for (const f of files) for (const m of raw(f).matchAll(/uses:\s*(\S+)/g)) expect(m[1], f).toMatch(/@v\d+$/);
  });
});
