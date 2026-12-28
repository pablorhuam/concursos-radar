import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

  it("preview-deploy builds with BUILD_ID and runs the smoke with the same EXPECTED_BUILD (head sha), so a stale build fails the smoke", () => {
    const list = steps("preview-deploy.yml", "deploy");
    const id = indexOfStep(list, "Compute build id");
    expect(list[id]!.env?.["HEAD_SHA"]).toContain("github.event.pull_request.head.sha");
    expect(list[id]!.run).toContain("BUILD_ID=");
    expect(id).toBeLessThan(indexOfStep(list, "Build site"));
    const smoke = list[indexOfStep(list, "Smoke test")]!;
    expect(smoke.env?.["EXPECTED_BUILD"]).toBe("${{ env.BUILD_ID }}");
  });

  it("preview-deploy smoke follows meta.json (EXPECT_DATA=auto) instead of pinning sample data forever", () => {
    const smoke = steps("preview-deploy.yml", "deploy")[indexOfStep(steps("preview-deploy.yml", "deploy"), "Smoke test")]!;
    expect(smoke.env?.["EXPECT_DATA"]).toBe("auto");
    expect(smoke.env).not.toHaveProperty("EXPECT_SAMPLE");
    expect(raw("preview-deploy.yml")).not.toContain("EXPECT_SAMPLE");
  });

  it("collect-headless schedules itself every 6 hours (no dispatch token needed), keeps manual dispatch, runs the script through bash and skips without KIRO_API_KEY", () => {
    const w = load("collect-headless.yml");
    expect(Object.keys(w["on"]).sort()).toEqual(["schedule", "workflow_dispatch"]);
    expect(w["on"]["schedule"]).toEqual([{ cron: "17 */6 * * *" }]);
    // Target comes from dispatch inputs, else from variables; only validated values leave the gate step.
    const gate = steps("collect-headless.yml", "collect")[0]!;
    expect(gate.env?.["INPUT_BUCKET"]).toBe("${{ inputs.bucket || vars.COLLECT_BUCKET }}");
    expect(gate.env?.["INPUT_FUNCTION"]).toBe("${{ inputs.function || vars.COLLECT_FUNCTION }}");
    expect(raw("collect-headless.yml")).not.toMatch(/\$\{\{\s*inputs\.(bucket|function)\s*\}\}/);
    expect(raw("collect-headless.yml")).toContain("steps.gate.outputs.bucket");
    const text = raw("collect-headless.yml");
    expect(text).toContain("bash scripts/headless-collect.sh collect");
    expect(text).toContain("secrets.KIRO_API_KEY");
    expect(text).toContain("vars.AWS_COLLECT_ROLE_ARN");
    expect(text).toContain("headless skipped");
    expect(text).not.toContain("--trust-all-tools");
    // The skip happens before any AWS or Kiro step, so data is never touched without the key.
    expect(text.indexOf("headless skipped")).toBeLessThan(text.indexOf("configure-aws-credentials"));
    expect(text.indexOf("headless skipped")).toBeLessThan(text.indexOf("Install Kiro CLI"));
  });

  type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; if?: string };
  const steps = (f: string, job: string): Step[] => load(f)["jobs"][job].steps;
  const indexOfStep = (list: Step[], needle: string): number => {
    const i = list.findIndex((st) => `${st.name ?? ""} ${st.uses ?? ""}`.includes(needle));
    expect(i, `step with "${needle}"`).toBeGreaterThanOrEqual(0);
    return i;
  };

  it("the collect gate step, executed for real, accepts a valid target and refuses an invalid or missing one", () => {
    const run = steps("collect-headless.yml", "collect")[0]!.run as string;
    const gate = (env: Record<string, string>): string[] => {
      const out = join(mkdtempSync(join(tmpdir(), "gate-")), "output");
      writeFileSync(out, "");
      spawnSync("bash", ["-c", run], { env: { PATH: process.env["PATH"] ?? "", GITHUB_OUTPUT: out, KIRO_API_KEY: "k", AWS_COLLECT_ROLE_ARN: "r", INPUT_BUCKET: "", INPUT_FUNCTION: "", ...env } });
      return readFileSync(out, "utf8").trim().split("\n");
    };
    expect(gate({ INPUT_BUCKET: "concursos-radar-preview-sitebucket-abc", INPUT_FUNCTION: "concursos-radar-preview-pipeline" })).toEqual(["bucket=concursos-radar-preview-sitebucket-abc", "function=concursos-radar-preview-pipeline", "enabled=true"]);
    expect(gate({ INPUT_BUCKET: "bad;touch x", INPUT_FUNCTION: "f" })).toEqual(["enabled=false"]);
    expect(gate({})).toEqual(["enabled=false"]);
    expect(gate({ KIRO_API_KEY: "", INPUT_BUCKET: "concursos-radar-preview-sitebucket-abc", INPUT_FUNCTION: "f" })).toEqual(["enabled=false"]);
  });

  it("review fix: headless job order is install Kiro, run Kiro WITHOUT AWS credentials, then configure AWS, upload, invoke", () => {
    const list = steps("collect-headless.yml", "collect");
    const install = indexOfStep(list, "Install Kiro CLI");
    const collect = indexOfStep(list, "Run headless collection");
    const aws = indexOfStep(list, "configure-aws-credentials");
    const upload = indexOfStep(list, "Upload candidates");
    const invoke = indexOfStep(list, "Invoke pipeline ingest");
    expect([install, collect, aws, upload, invoke]).toEqual([...[install, collect, aws, upload, invoke]].sort((x, y) => x - y));
    expect(list.filter((st) => st.uses?.startsWith("aws-actions/configure-aws-credentials"))).toHaveLength(1);
    // No AWS credentials step before the model, and the model step gets a clean environment.
    const run = list[collect]?.run ?? "";
    expect(run).toMatch(/env -i /);
    expect(run).toContain("KIRO_API_KEY=");
    for (const forbidden of ["AWS_", "GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_ID_TOKEN", "INPUT_"]) expect(run, forbidden).not.toContain(forbidden);
    expect(Object.keys(list[collect]?.env ?? {})).toEqual(["KIRO_API_KEY"]);
    // The Kiro key is not in the job environment, so install and AWS steps never see it.
    expect(load("collect-headless.yml")["jobs"]["collect"].env).toBeUndefined();
    expect(list[install]?.env).not.toHaveProperty("KIRO_API_KEY");
  });

  it("extraction: download then model run, both BEFORE AWS credentials, then upload extractions, then invoke; failures only warn", () => {
    const list = steps("collect-headless.yml", "collect");
    const idx = {
      install: indexOfStep(list, "Install Kiro CLI"),
      collect: indexOfStep(list, "Run headless collection"),
      poppler: indexOfStep(list, "Install poppler-utils"),
      fetch: indexOfStep(list, "Download edital documents"),
      extract: indexOfStep(list, "Run headless extraction"),
      aws: indexOfStep(list, "configure-aws-credentials"),
      uploadCandidates: indexOfStep(list, "Upload candidates"),
      uploadExtractions: indexOfStep(list, "Upload extractions"),
      invoke: indexOfStep(list, "Invoke pipeline ingest"),
    };
    const order = [idx.install, idx.collect, idx.poppler, idx.fetch, idx.extract, idx.aws, idx.uploadCandidates, idx.uploadExtractions, idx.invoke];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);

    // The download is deterministic: no model, no secrets, clean environment.
    const fetchStep = list[idx.fetch] as Step;
    expect(fetchStep.run).toContain("node scripts/fetch-edital-text.mjs");
    expect(fetchStep.run).toMatch(/env -i /);
    expect(fetchStep.run).not.toMatch(/kiro-cli|KIRO_API_KEY|AWS_|GITHUB_TOKEN|GH_TOKEN|ACTIONS_ID_TOKEN/);
    expect(Object.keys(fetchStep.env ?? {})).toEqual(["SITE_URL"]);

    // The extraction model gets only the key and model names, and no tool trust flags exist in the workflow.
    const extractStep = list[idx.extract] as Step;
    expect(extractStep.run).toContain("bash scripts/headless-extract.sh out/edital-text out");
    expect(extractStep.run).toMatch(/env -i /);
    for (const forbidden of ["AWS_", "GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_ID_TOKEN", "INPUT_", "--trust-all-tools", "--trust-tools"]) expect(extractStep.run, forbidden).not.toContain(forbidden);
    expect(Object.keys(extractStep.env ?? {}).sort()).toEqual(["KIRO_API_KEY", "KIRO_EXTRACT_FALLBACK_MODEL", "KIRO_EXTRACT_MODEL"]);
    expect(extractStep.env?.["KIRO_EXTRACT_MODEL"]).toBe("${{ vars.KIRO_EXTRACT_MODEL }}");

    // Extraction failure only warns and records the exit code; it never fails the job before the ingest.
    for (const st of [fetchStep, extractStep]) {
      expect(st.run).toContain("set +e");
      expect(st.run).toContain('echo "rc=$rc" >> "$GITHUB_OUTPUT"');
      expect(st.run).toContain("::warning");
    }
    // The extraction steps are gated like the rest and nothing downstream requires their success.
    expect(extractStep.if).toContain("steps.gate.outputs.enabled == 'true'");
    for (const st of [list[idx.uploadExtractions], list[idx.invoke]] as Step[]) expect(st.if ?? "").not.toMatch(/steps\.(fetch|extract)\.outputs\.rc/);

    // The uploads land in the prefixes the pipeline reads, from the paths the scripts write.
    const upload = (list[idx.uploadExtractions] as Step).run ?? "";
    expect(upload).toContain("inbox/extractions/");
    expect(upload).toContain("inbox/edital-text/");
    // Only one AWS credential step, and the Kiro installer stays pinned.
    expect(list.filter((st) => st.uses?.startsWith("aws-actions/configure-aws-credentials"))).toHaveLength(1);
    expect(raw("collect-headless.yml")).toContain('KIRO_CLI_VERSION: "3.14.0"');
  });

  it("search fallback: select, model and source download run BEFORE AWS credentials with env -i; only web_search is trusted; failures only warn; uploads after credentials", () => {
    const list = steps("collect-headless.yml", "collect");
    const idx = {
      extract: indexOfStep(list, "Run headless extraction"),
      select: indexOfStep(list, "Select search targets"),
      search: indexOfStep(list, "Run headless search"),
      sources: indexOfStep(list, "Download search sources"),
      aws: indexOfStep(list, "configure-aws-credentials"),
      uploadExtractions: indexOfStep(list, "Upload extractions"),
      uploadSearches: indexOfStep(list, "Upload searches"),
      invoke: indexOfStep(list, "Invoke pipeline ingest"),
    };
    const order = [idx.extract, idx.select, idx.search, idx.sources, idx.aws, idx.uploadExtractions, idx.uploadSearches, idx.invoke];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);

    const selectStep = list[idx.select] as Step;
    const searchStep = list[idx.search] as Step;
    const sourcesStep = list[idx.sources] as Step;
    for (const st of [selectStep, searchStep, sourcesStep]) {
      expect(st.run).toMatch(/env -i /);
      for (const forbidden of ["AWS_", "GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_ID_TOKEN", "INPUT_", "--trust-all-tools", "web_fetch"]) expect(st.run, forbidden).not.toContain(forbidden);
      expect(st.run).toContain("set +e");
      expect(st.run).toContain('echo "rc=$rc" >> "$GITHUB_OUTPUT"');
      expect(st.run).toContain("::warning");
      expect(st.if).toContain("steps.gate.outputs.enabled == 'true'");
    }
    expect(selectStep.run).toContain("node scripts/select-search-targets.mjs");
    expect(searchStep.run).toContain("bash scripts/headless-search-fields.sh");
    expect(sourcesStep.run).toContain("node scripts/fetch-search-sources.mjs");
    // Only the model step sees the Kiro key; the select and download steps get no secrets at all.
    expect(Object.keys(searchStep.env ?? {}).sort()).toEqual(["KIRO_API_KEY", "KIRO_SEARCH_MODEL"]);
    expect(searchStep.run).toMatch(/env -i PATH="\$PATH" HOME="\$HOME" LANG=C\.UTF-8 KIRO_API_KEY="\$KIRO_API_KEY"/);
    for (const st of [selectStep, sourcesStep]) {
      expect(JSON.stringify(st.env ?? {})).not.toMatch(/KIRO|secrets\./);
      expect(st.run).not.toMatch(/kiro-cli|KIRO_API_KEY/);
    }
    // Trust: the only tool trusted anywhere in the workflow or the script is web_search.
    const sh = readFileSync(join(import.meta.dirname, "../../scripts/headless-search-fields.sh"), "utf8");
    expect(sh.match(/--trust-tools=\w+/g)).toEqual(["--trust-tools=web_search"]);
    expect(sh).not.toMatch(/trust-all-tools|web_fetch/);
    expect(raw("collect-headless.yml")).not.toMatch(/trust-all-tools|web_fetch|--trust-tools/);
    // Search failures never fail the job, and nothing downstream depends on them.
    for (const st of [list[idx.uploadSearches], list[idx.invoke]] as Step[]) expect(st.if ?? "").not.toMatch(/steps\.(select|search|sources)\.outputs\.rc/);
    // Uploads land in the prefixes the ingest reads.
    const upload = (list[idx.uploadSearches] as Step).run ?? "";
    expect(upload).toContain("inbox/searches/");
    expect(upload).toContain("inbox/search-text/");
    expect(list.filter((st) => st.uses?.startsWith("aws-actions/configure-aws-credentials"))).toHaveLength(1);
  });

  it("review fix: the Kiro installer is pinned by version and by checksum, never piped to a shell", () => {
    for (const f of ["collect-headless.yml", "pr-review.yml"]) {
      const text = raw(f);
      expect(text, f).not.toMatch(/curl[^\n]*\|\s*(ba)?sh/);
      expect(text, f).toMatch(/KIRO_CLI_VERSION: "\d+\.\d+\.\d+"/);
      expect(text, f).toMatch(/KIRO_INSTALLER_SHA256: "[0-9a-f]{64}"/);
      expect(text, f).toContain("sha256sum --check --strict");
      expect(text, f).toContain('--version "$KIRO_CLI_VERSION"');
    }
  });

  it("review fix: the ingest step fails on a Lambda error or a lock conflict", () => {
    const list = steps("collect-headless.yml", "collect");
    const invoke = list[indexOfStep(list, "Invoke pipeline ingest")]?.run ?? "";
    expect(invoke).toContain("> out/invoke-meta.json");
    expect(invoke).toContain("node scripts/check-ingest-result.mjs out/invoke-meta.json out/ingest-result.json");
    expect(invoke.trim().split("\n").pop()).toContain("check-ingest-result.mjs");
  });

  it("pr-review uses KIRO_API_KEY by name, read-only trusted tools and skips when the secret is missing", () => {
    const text = raw("pr-review.yml");
    expect(text).toContain("secrets.KIRO_API_KEY");
    expect(text).toContain("--trust-tools=read_file,grep_search");
    expect(text).not.toContain("--trust-all-tools");
    expect(text).toContain("PR review skipped");
  });

  it("review fix: pr-review is read-only by default, the model job has no write token, fork PRs are skipped, output is redacted", () => {
    const w = load("pr-review.yml");
    expect(w["permissions"]).toEqual({ contents: "read" });
    const review = w["jobs"]["review"];
    const comment = w["jobs"]["comment"];
    expect(review.permissions).toEqual({ contents: "read" });
    expect(review.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(comment.permissions).toEqual({ contents: "read", "pull-requests": "write" });
    expect(comment.needs).toBe("review");
    // The write token and the Kiro key never meet in one job.
    expect(JSON.stringify(comment)).not.toContain("KIRO_API_KEY");
    expect(JSON.stringify(review)).not.toMatch(/GH_TOKEN|github\.token/);
    const modelStep = (review.steps as Step[]).find((st) => st.run?.includes("kiro-cli chat")) as Step;
    expect(modelStep.run).toMatch(/env -i /);
    expect(modelStep.run).toContain("node scripts/redact-secrets.mjs KIRO_API_KEY");
    expect(Object.keys(modelStep.env ?? {})).toEqual(["KIRO_API_KEY"]);
    expect(review.env).toBeUndefined();
  });

  it("no workflow contains a literal secret, account id or ARN", () => {
    for (const f of files) {
      expect(raw(f), f).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
      expect(raw(f), f).not.toMatch(/arn:aws:/);
    }
  });

  it("review fix: every action is pinned by full commit SHA (tag kept as a comment)", () => {
    for (const f of files) {
      const uses = [...raw(f).matchAll(/^\s*(?:- )?uses:\s*(.+)$/gm)].map((m) => m[1] as string);
      expect(uses.length, f).toBeGreaterThanOrEqual(0);
      for (const u of uses) expect(u, f).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+/);
    }
  });
});
