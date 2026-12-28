import { describe, expect, it } from "vitest";
import { githubTemplate } from "./helpers.js";

/**
 * Contract between GitHub and the trust policies. The `sub` strings below are what GitHub really issues for this
 * repository (immutable format, confirmed by `gh api repos/pablorhuam/concursos-radar/actions/oidc/customization/sub`
 * -> sub_claim_prefix "repo:pablorhuam@322740/concursos-radar@1514256415"; format documented in
 * https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims). They are written out literally on
 * purpose: importing the constant from the IaC would make this test agree with whatever the IaC says.
 */
const PREFIX = "repo:pablorhuam@322740/concursos-radar@1514256415";
const SUB_MAIN = `${PREFIX}:ref:refs/heads/main`; // workflow_dispatch and schedule on main both issue this
const SUB_FEAT = `${PREFIX}:ref:refs/heads/feat/x`;
const SUB_PR = `${PREFIX}:pull_request`;
const LEGACY_MAIN = "repo:pablorhuam/concursos-radar:ref:refs/heads/main";
const LEGACY_FEAT = "repo:pablorhuam/concursos-radar:ref:refs/heads/feat/x";
const LEGACY_PR = "repo:pablorhuam/concursos-radar:pull_request";
const SUB_KEY = "token.actions.githubusercontent.com:sub";
const AUD_KEY = "token.actions.githubusercontent.com:aud";

type Condition = Record<string, Record<string, string | string[]>>;

function trust(roleName: string): { condition: Condition; action: unknown } {
  const roles = Object.values(githubTemplate().findResources("AWS::IAM::Role"));
  const role = roles.find((r) => r.Properties.RoleName === roleName);
  const statements = role?.Properties.AssumeRolePolicyDocument.Statement as { Action: unknown; Condition: Condition }[];
  expect(statements).toHaveLength(1);
  return { condition: statements[0]!.Condition, action: statements[0]!.Action };
}

function glob(pattern: string, value: string): boolean {
  const re = pattern
    .split("")
    .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${re}$`).test(value);
}

/** Minimal IAM evaluation of StringEquals / StringLike: every operator and key must match (AND), any listed value may match (OR). */
function allowed(condition: Condition, claims: Record<string, string>): boolean {
  return Object.entries(condition).every(([op, keys]) => {
    expect(["StringEquals", "StringLike"]).toContain(op);
    return Object.entries(keys).every(([key, expected]) => {
      const actual = claims[key];
      if (actual === undefined) return false;
      return [expected].flat().some((e) => (op === "StringEquals" ? e === actual : glob(e, actual)));
    });
  });
}

const claims = (sub: string) => ({ [SUB_KEY]: sub, [AUD_KEY]: "sts.amazonaws.com" });

describe("OIDC trust policies match the claims GitHub issues (immutable subject)", () => {
  it("collect role trust is exactly StringEquals sub = main (immutable) and aud = sts, no wildcards", () => {
    const { condition, action } = trust("concursos-radar-github-collect");
    expect(action).toBe("sts:AssumeRoleWithWebIdentity");
    expect(condition).toEqual({
      StringEquals: { [AUD_KEY]: "sts.amazonaws.com", [SUB_KEY]: SUB_MAIN },
    });
    expect(JSON.stringify(condition)).not.toMatch(/[*?]/);
  });

  it("preview role trust accepts only the two immutable subjects", () => {
    const { condition } = trust("concursos-radar-github-preview-deploy");
    expect(condition.StringEquals).toEqual({ [AUD_KEY]: "sts.amazonaws.com" });
    expect(condition.StringLike).toEqual({ [SUB_KEY]: [`${PREFIX}:ref:refs/heads/feat/*`, SUB_PR] });
  });

  it("collect role allows main (workflow_dispatch and schedule) and denies feature branches, pull requests, other repos, other audiences and the legacy format", () => {
    const { condition } = trust("concursos-radar-github-collect");
    expect(allowed(condition, claims(SUB_MAIN))).toBe(true);
    expect(allowed(condition, claims(SUB_FEAT))).toBe(false);
    expect(allowed(condition, claims(SUB_PR))).toBe(false);
    expect(allowed(condition, claims(`${PREFIX}:ref:refs/heads/main-evil`))).toBe(false);
    expect(allowed(condition, claims(`${PREFIX}:environment:prod`))).toBe(false);
    expect(allowed(condition, claims("repo:pablorhuam@322740/other@999:ref:refs/heads/main"))).toBe(false);
    expect(allowed(condition, claims(LEGACY_MAIN))).toBe(false);
    expect(allowed(condition, { ...claims(SUB_MAIN), [AUD_KEY]: "https://github.com/pablorhuam" })).toBe(false);
  });

  it("preview role allows feat/* and pull requests, denies main, other repos and the legacy format", () => {
    const { condition } = trust("concursos-radar-github-preview-deploy");
    expect(allowed(condition, claims(SUB_FEAT))).toBe(true);
    expect(allowed(condition, claims(SUB_PR))).toBe(true);
    expect(allowed(condition, claims(SUB_MAIN))).toBe(false);
    expect(allowed(condition, claims("repo:pablorhuam@322740/other@999:pull_request"))).toBe(false);
    for (const legacy of [LEGACY_FEAT, LEGACY_PR, LEGACY_MAIN]) expect(allowed(condition, claims(legacy))).toBe(false);
  });
});
