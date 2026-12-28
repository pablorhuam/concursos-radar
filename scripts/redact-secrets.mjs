#!/usr/bin/env node
// Filters stdin to stdout and replaces secret-looking text with [redacted]: the exact values of the environment
// variables named in the arguments, plus every pattern of scripts/scan-secrets.mjs (tokens, key ids, 12-digit ids).
// Used before model output is posted anywhere public. Usage: node scripts/redact-secrets.mjs [ENV_NAME ...]
import { readFileSync } from "node:fs";
import { RULES } from "./scan-secrets.mjs";

export function redact(text, secretValues) {
  let out = text;
  for (const v of secretValues) if (v && v.length >= 8) out = out.split(v).join("[redacted]");
  for (const r of RULES) out = out.replace(new RegExp(r.re.source, "g"), "[redacted]");
  return out;
}

const names = process.argv.slice(2);
process.stdout.write(redact(readFileSync(0, "utf8"), names.map((n) => process.env[n] ?? "")));
