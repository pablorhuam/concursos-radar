import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { names } from "../../infra/lib/site-stack.js";

const runbook = readFileSync(join(import.meta.dirname, "../../docs/RUNBOOK.md"), "utf8");

describe("docs/RUNBOOK.md matches the code", () => {
  it("lists the exact stack, function, table, parameter and variable names", () => {
    for (const stage of ["preview", "prod"] as const) {
      const n = names(stage);
      for (const v of [n.stack, n.tokenParam]) expect(runbook, v).toContain(v);
    }
    expect(runbook).toContain("concursos-radar-<stage>-pipeline");
    for (const v of ["KIRO_API_KEY", "AWS_PREVIEW_ROLE_ARN", "AWS_COLLECT_ROLE_ARN", "concursos-radar-github", "SiteBucketName", "PublishSuccess"]) {
      expect(runbook, v).toContain(v);
    }
  });

  it("has no em dashes and no 12-digit ids", () => {
    expect(runbook).not.toContain("\u2014");
    expect(runbook).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
  });
});
