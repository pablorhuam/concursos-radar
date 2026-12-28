#!/usr/bin/env node
// Secret scan for CI: fails on 12-digit AWS account ids, AWS access key ids, GitHub tokens and private key blocks
// in tracked files. Usage: node scripts/scan-secrets.mjs [file ...]   (default: every file known to git)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RULES = [
  { name: "12-digit id (AWS account id)", re: /(?<!\d)\d{12}(?!\d)/ },
  { name: "AWS access key id", re: /AKIA[0-9A-Z]{16}/ },
  { name: "GitHub token", re: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: "GitHub fine-grained token", re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { name: "private key block", re: /BEGIN [A-Z ]*PRIVATE KEY/ },
];

// Lockfiles hold integrity hashes, not secrets; binary assets are skipped by extension.
const SKIP = /(^|\/)package-lock\.json$|\.(png|jpg|jpeg|gif|ico|webp|woff2?|zip)$/;

/** Returns [{ rule, line }] for one text. The matched value is never returned, so reports cannot leak it. */
export function scanText(text) {
  const findings = [];
  text.split("\n").forEach((line, i) => {
    for (const r of RULES) if (r.re.test(line)) findings.push({ rule: r.name, line: i + 1 });
  });
  return findings;
}

export function scanFiles(files) {
  const out = [];
  for (const f of files) {
    if (SKIP.test(f)) continue;
    let text;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    for (const x of scanText(text)) out.push({ file: f, ...x });
  }
  return out;
}

function trackedFiles() {
  const list = (args) => execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);
  return [...new Set([...list(["ls-files"]), ...list(["ls-files", "--others", "--exclude-standard"])])];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const files = args.length > 0 ? args : trackedFiles();
  const findings = scanFiles(files);
  for (const f of findings) console.error(`FAIL  ${f.file}:${f.line}: ${f.rule}`);
  console.log(findings.length === 0 ? `scan-secrets: ${files.length} file(s) clean` : `scan-secrets: ${findings.length} finding(s)`);
  process.exit(findings.length === 0 ? 0 : 1);
}
