import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
const node = (script: string, args: string[], input?: string, env: Record<string, string> = {}) =>
  spawnSync(process.execPath, [join(root, "scripts", script), ...args], { encoding: "utf8", input, env: { ...process.env, ...env } });

function files(meta: unknown, result: unknown): [string, string] {
  const dir = mkdtempSync(join(tmpdir(), "ingest-"));
  const m = join(dir, "meta.json");
  const r = join(dir, "result.json");
  writeFileSync(m, typeof meta === "string" ? meta : JSON.stringify(meta));
  writeFileSync(r, typeof result === "string" ? result : JSON.stringify(result));
  return [m, r];
}

describe("check-ingest-result (the ingest workflow step must fail on Lambda error or lock)", () => {
  it("passes on a normal summary", () => {
    const r = node("check-ingest-result.mjs", files({ StatusCode: 200 }, { mode: "ingest", published: true, reason: "published", total: 3 }));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ingest ok: published=true reason=published total=3");
  });
  it("passes when nothing new was published (not a failure)", () => {
    expect(node("check-ingest-result.mjs", files({ StatusCode: 200 }, { published: false, reason: "no-valid-items", total: 0 })).status).toBe(0);
  });
  it("RED case: fails on FunctionError even though aws lambda invoke itself exited 0", () => {
    const r = node("check-ingest-result.mjs", files({ StatusCode: 200, FunctionError: "Unhandled" }, { errorMessage: "boom", errorType: "Error" }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Lambda function error: Unhandled");
  });
  it("RED case: fails when the run was locked by another run", () => {
    const r = node("check-ingest-result.mjs", files({ StatusCode: 200 }, { mode: "ingest", published: false, reason: "locked", total: 0 }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("locked");
  });
  it("RED case: fails when every source failed (total-failure), even though the Lambda returned 200", () => {
    const r = node("check-ingest-result.mjs", files({ StatusCode: 200 }, { published: false, reason: "total-failure", total: 0 }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("::error title=ingest failed::");
    expect(r.stderr).toContain("total-failure");
  });
  it("fails on a bad status code, missing or malformed files, and exits 2 on usage errors", () => {
    expect(node("check-ingest-result.mjs", files({ StatusCode: 500 }, { published: true })).status).toBe(1);
    expect(node("check-ingest-result.mjs", files("not json", "also not")).status).toBe(1);
    expect(node("check-ingest-result.mjs", []).status).toBe(2);
  });
});

describe("redact-secrets (model output is filtered before it is posted as a comment)", () => {
  const key = "kiro_" + "k".repeat(24);
  const ghp = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
  it("replaces the exact secret value and token patterns, keeps the rest", () => {
    const r = node("redact-secrets.mjs", ["KIRO_API_KEY"], `finding: leaked ${key} and ${ghp} in config. keep this.`, { KIRO_API_KEY: key });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain(key);
    expect(r.stdout).not.toContain(ghp);
    expect(r.stdout).toContain("finding: leaked [redacted] and [redacted] in config. keep this.");
  });
  it("an unset or short variable never redacts everything", () => {
    const r = node("redact-secrets.mjs", ["MISSING", "SHORT"], "plain text a b c", { SHORT: "a" });
    expect(r.stdout).toBe("plain text a b c");
  });
});
