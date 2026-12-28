import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The owner's example for a field missing from an edital must never become data: it has to come from the
// search or stay "nao extraido". This guard fails when the example numbers appear in any file outside test/ and e2e/.
// .agents/ holds the task bookkeeping with the owner's literal request, so it is the only other exception.
const root = join(import.meta.dirname, "../..");
const NEEDLES = [["21", ".901,70"], ["21", "901.70"], ["21", "901,70"], ["21", ".901.70"]].map((p) => p.join(""));
const ALLOWED_PREFIXES = ["test/", "e2e/", ".agents/"];
const SKIP_BINARY = /\.(png|jpg|jpeg|gif|ico|webp|woff2?|zip)$/;

/** Returns the needles found in `text` (also with thousands separators written with a space or nbsp). */
export function findOwnerExample(text: string): string[] {
  const flat = text.replace(/[\u00a0\u202f ]/g, "");
  return NEEDLES.filter((n) => flat.includes(n));
}

function candidateFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter((f) => f && !ALLOWED_PREFIXES.some((p) => f.startsWith(p)) && !SKIP_BINARY.test(f) && f !== "package-lock.json");
}

describe("owner example numbers never appear outside test/ and e2e/", () => {
  it("the detector flags every spelling of the example", () => {
    for (const s of ["R$ 21.901,70", "valor 21901.70", "21901,70", "21 901,70"]) expect(findOwnerExample(s), s).not.toEqual([]);
    expect(findOwnerExample("R$ 4.321,50 e 2025-07-31")).toEqual([]);
  });

  it("no tracked or new file outside test/, e2e/ and .agents/ contains them (src, scripts, prompts, web, taxonomy, infra, docs, workflows, root docs)", () => {
    const hits: string[] = [];
    for (const f of candidateFiles()) {
      let text: string;
      try {
        text = readFileSync(join(root, f), "utf8");
      } catch {
        continue;
      }
      if (findOwnerExample(text).length > 0) hits.push(f);
    }
    expect(hits).toEqual([]);
  });
});
