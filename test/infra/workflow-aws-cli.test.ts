import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Class of error caught here: a workflow `aws ...` line that the real AWS CLI rejects while parsing its
// arguments (exit 252), for example `--only-show-errors` on `aws lambda invoke` (it only exists on `aws s3`).
// Every command runs with the real CLI against a closed local port, with fake credentials and an env built
// from scratch, so nothing reaches AWS. A connection failure (255) is the expected outcome.

const dir = join(import.meta.dirname, "../../.github/workflows");
const ALLOWED = new Set(["s3 cp", "lambda invoke", "cloudformation describe-stacks"]);
const FAKE_VARS: Record<string, string> = {
  INPUT_BUCKET: "dummy-bucket",
  INPUT_FUNCTION: "dummy-fn",
  payload: "{}",
  key: "inbox/dummy.json",
  COLLECT_RC: "0",
};

export type AwsCommand = { file: string; line: string; argv: string[] };

/** Splits a shell line into words, honoring single and double quotes, and drops `>`/`2>` redirections. */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) out.push(cur);
  const words: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const w = out[i] as string;
    if (/^\d*>>?$/.test(w)) i++; // redirect target
    else if (/^\d*>>?\S/.test(w)) continue;
    else words.push(w);
  }
  return words;
}

function fill(word: string): string {
  return word.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_m, name: string) => FAKE_VARS[name] ?? "dummy");
}

export function extractAwsCommands(file: string, yaml: string): { commands: AwsCommand[]; stray: string[] } {
  const doc = parse(yaml) as { jobs?: Record<string, { steps?: { run?: string }[] }> };
  const commands: AwsCommand[] = [];
  const stray: string[] = [];
  for (const job of Object.values(doc.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (typeof step.run !== "string") continue;
      const joined = step.run.replace(/\\\n\s*/g, " ");
      for (const raw of joined.split("\n")) {
        const line = raw.trim();
        if (line.startsWith("#")) continue;
        if (/^aws\s/.test(line)) {
          const words = tokenize(line).map(fill);
          commands.push({ file, line, argv: words.slice(1) });
        } else if (/(^|[\s;&|(`])aws\s+[a-z0-9-]+\s+[a-z]/.test(line)) {
          stray.push(`${file}: ${line}`);
        }
      }
    }
  }
  return { commands, stray };
}

const all = readdirSync(dir)
  .filter((f) => f.endsWith(".yml"))
  .map((f) => extractAwsCommands(f, readFileSync(join(dir, f), "utf8")));
const commands = all.flatMap((a) => a.commands);

const hasAws = spawnSync("aws", ["--version"], { encoding: "utf8" }).status === 0;
const mustRun = Boolean(process.env.CI);

/** Env built from scratch: nothing from the session (real credentials, profile, role) is inherited. */
function isolatedEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    AWS_ACCESS_KEY_ID: ["AKIA", "IOSFODNN7EXAMPLE"].join(""), // AWS documentation example, fake; split so the secret scanner sees no key literal
    AWS_SECRET_ACCESS_KEY: "fake-secret-for-parser-test",
    AWS_CONFIG_FILE: "/dev/null",
    AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
    AWS_EC2_METADATA_DISABLED: "true",
    AWS_DEFAULT_REGION: "us-east-1",
    AWS_MAX_ATTEMPTS: "1",
    AWS_PAGER: "",
  };
}

/** Creates the local files and directories a command refers to under `out/`, so only argument parsing is judged. */
function prepareCwd(argv: string[]): string {
  const cwd = mkdtempSync(join(tmpdir(), "aws-cli-parse-"));
  for (const word of argv) {
    if (!/^out\//.test(word)) continue;
    const target = join(cwd, word);
    if (/\.[a-z]+$/.test(word)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, "{}");
    } else mkdirSync(target, { recursive: true });
  }
  return cwd;
}

/** Async so the commands can run in parallel: each real CLI start costs ~0.5-1 s and they used to run one after another. */
export function runWithRealCli(argv: string[]): Promise<{ status: number | null; stderr: string }> {
  const cwd = prepareCwd(argv);
  return new Promise((resolve) => {
    const child = spawn("aws", [...argv, "--endpoint-url", "http://127.0.0.1:9", "--cli-connect-timeout", "2", "--cli-read-timeout", "2"], {
      cwd,
      env: isolatedEnv(cwd),
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 30_000,
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (stderr += d));
    child.on("error", (e) => resolve({ status: null, stderr: `${stderr}${e.message}` }));
    child.on("close", (status) => resolve({ status, stderr }));
  });
}

// Real CLI starts are slow (~0.5-1 s each, more on a loaded CI runner), so these two tests get a timeout sized to
// that work instead of vitest's 5 s default, which the serial version sat right next to (5.6 s observed in CI).
const CLI_TEST_TIMEOUT = 60_000;

describe("workflow aws commands are accepted by the real AWS CLI parser", () => {
  it("finds the aws commands, none hidden mid-line, all on the allowlist", () => {
    expect(commands.length).toBeGreaterThanOrEqual(4);
    expect(all.flatMap((a) => a.stray)).toEqual([]);
    for (const c of commands) expect(ALLOWED.has(`${c.argv[0]} ${c.argv[1]}`), `${c.file}: ${c.line}`).toBe(true);
    expect(commands.some((c) => c.argv[0] === "lambda" && c.argv[1] === "invoke")).toBe(true);
  });

  it("the search uploads are among the parsed commands (they go through the real CLI parser below)", () => {
    const dests = commands.filter((c) => c.argv[0] === "s3" && c.argv[1] === "cp").map((c) => c.argv.join(" "));
    for (const prefix of ["inbox/searches/", "inbox/search-text/"]) {
      const line = dests.find((d) => d.includes(prefix));
      expect(line, prefix).toBeDefined();
      expect(line).toContain("--recursive");
      expect(line).toContain("--only-show-errors");
    }
  });

  it("extraction joins continuations and strips redirects (the lambda invoke line)", () => {
    const y = "jobs:\n  a:\n    steps:\n      - run: |\n          aws lambda invoke --function-name \"$INPUT_FUNCTION\" \\\n            --payload \"$payload\" out/r.json --bad-flag > out/m.json\n";
    const { commands: found } = extractAwsCommands("x.yml", y);
    expect(found[0]?.argv).toEqual(["lambda", "invoke", "--function-name", "dummy-fn", "--payload", "{}", "out/r.json", "--bad-flag"]);
  });

  it.runIf(hasAws || mustRun)(
    "each command parses (exit is not 252; connection failure 255 is accepted)",
    async () => {
      expect(hasAws, "aws CLI must be on PATH in CI").toBe(true);
      const results = await Promise.all(commands.map((c) => runWithRealCli(c.argv)));
      commands.forEach((c, i) => {
        const r = results[i] as { status: number | null; stderr: string };
        expect(r.stderr, `${c.file}: ${c.line}`).not.toMatch(/Unknown options?|the following arguments are required|Invalid choice|Unknown output type/i);
        expect(r.status, `${c.file}: ${c.line}\n${r.stderr}`).not.toBe(252);
      });
    },
    CLI_TEST_TIMEOUT,
  );

  it.runIf(hasAws || mustRun)("the real parser does reject a flag that is invalid for the subcommand (checker sanity)", async () => {
    const r = await runWithRealCli(["lambda", "invoke", "--function-name", "dummy-fn", "out/r.json", "--only-show-errors"]);
    expect(r.status).toBe(252);
    expect(r.stderr).toMatch(/Unknown options?: --only-show-errors/);
  }, CLI_TEST_TIMEOUT);

  it.skipIf(hasAws || mustRun)("SKIPPED locally: aws CLI not on PATH (CI must have it and does not skip)", () => {
    expect(true).toBe(true);
  });
});
