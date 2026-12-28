import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { scanFiles, scanText } from "../../scripts/scan-secrets.mjs";

// Secrets are assembled at runtime so this file itself stays clean for the scan.
const digits12 = "1234".repeat(3);
const akia = "AKIA" + "ABCDEFGHIJKLMNOP";
const ghp = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2";
const pem = "-----BEGIN " + "PRIVATE KEY-----";

describe("scan-secrets", () => {
  it("RED: flags each secret kind and reports rule and line, never the value", () => {
    const text = ["ok line", `account ${digits12} here`, akia, `token=${ghp}`, pem].join("\n");
    const found = scanText(text);
    expect(found.map((f) => f.line)).toEqual([2, 3, 4, 5]);
    expect(found.map((f) => f.rule)).toEqual([
      "12-digit id (AWS account id)",
      "AWS access key id",
      "GitHub token",
      "private key block",
    ]);
    expect(JSON.stringify(found)).not.toContain(digits12);
  });

  it("GREEN: ignores 11 and 13 digit numbers, hex ids and normal text", () => {
    expect(scanText("n=12345678901 and 1234567890123 and 0xdeadbeef and https://example.com/a/b")).toEqual([]);
  });

  it("CLI exits 1 on a dirty file and 0 on a clean one", () => {
    const dir = mkdtempSync(join(tmpdir(), "scan-"));
    const dirty = join(dir, "dirty.txt");
    const clean = join(dir, "clean.txt");
    writeFileSync(dirty, `role arn:aws:iam::${digits12}:role/x\n`);
    writeFileSync(clean, "nothing here\n");
    const script = join(import.meta.dirname, "../../scripts/scan-secrets.mjs");
    const bad = spawnSync(process.execPath, [script, dirty, clean], { encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("dirty.txt:1");
    expect(bad.stderr).not.toContain(digits12);
    expect(spawnSync(process.execPath, [script, clean], { encoding: "utf8" }).status).toBe(0);
    expect(scanFiles([dirty, clean])).toHaveLength(1);
  });
});
