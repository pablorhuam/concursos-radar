#!/usr/bin/env node
// Static IaC rule: fails when a synthesized CloudFormation template contains a resource type that
// would add fixed monthly cost or breaks the serverless, cost-optimized design.
// Usage: node scripts/check-iac-rules.mjs [dir-or-template ...]   (default: cdk.out)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FORBIDDEN = [
  /^AWS::WAFv2::/,
  /^AWS::WAF::/,
  /^AWS::WAFRegional::/,
  /^AWS::EC2::NatGateway$/,
  /^AWS::EC2::VPC$/,
  /^AWS::RDS::/,
  /^AWS::ApiGateway::/,
  /^AWS::ApiGatewayV2::/,
  /^AWS::ElasticLoadBalancingV2::/,
  /^AWS::ElasticLoadBalancing::/,
];

/** Returns the list of violations (logical id + type) for one parsed template. */
export function findViolations(template) {
  const out = [];
  const resources = template && typeof template === "object" ? (template.Resources ?? {}) : {};
  for (const [id, res] of Object.entries(resources)) {
    const type = res && typeof res === "object" ? String(res.Type ?? "") : "";
    if (FORBIDDEN.some((re) => re.test(type))) out.push({ id, type });
  }
  return out;
}

function collect(path, files = []) {
  const st = statSync(path);
  if (st.isFile()) {
    if (path.endsWith(".template.json") || path.endsWith(".json")) files.push(path);
    return files;
  }
  for (const name of readdirSync(path)) {
    if (name.startsWith("asset.") || name === "node_modules") continue;
    const p = join(path, name);
    if (statSync(p).isDirectory()) collect(p, files);
    else if (name.endsWith(".template.json")) files.push(p);
  }
  return files;
}

export function checkPaths(paths) {
  const files = paths.flatMap((p) => collect(resolve(p)));
  const report = [];
  for (const file of files) {
    const violations = findViolations(JSON.parse(readFileSync(file, "utf8")));
    report.push({ file, violations });
  }
  return { files, report, ok: files.length > 0 && report.every((r) => r.violations.length === 0) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const { files, report, ok } = checkPaths(args.length > 0 ? args : ["cdk.out"]);
  if (files.length === 0) {
    console.error("check-iac-rules: no templates found. Run `npm run synth` first.");
    process.exit(2);
  }
  for (const r of report) {
    if (r.violations.length === 0) console.log(`ok    ${r.file}`);
    else for (const v of r.violations) console.error(`FAIL  ${r.file}: ${v.id} is ${v.type} (forbidden)`);
  }
  console.log(ok ? `check-iac-rules: ${files.length} template(s) passed` : "check-iac-rules: FAILED");
  process.exit(ok ? 0 : 1);
}
