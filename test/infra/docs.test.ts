import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const DOCS = ["PRODUCT.md", "DESIGN.md", "SECURITY.md", "CONSTRAINTS.md", "README.md", "docs/ACCEPTANCE.md", "docs/RUNBOOK.md", "docs/COST.md", "docs/PR_BODY.md"];

describe("documentation", () => {
  it.each(DOCS)("%s has no em dash, no question mark and no 12-digit id", (f) => {
    const t = read(f);
    expect(t).not.toContain("\u2014");
    expect(t).not.toContain("?");
    expect(t).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
  });

  it.each(["PRODUCT.md", "DESIGN.md", "SECURITY.md", "CONSTRAINTS.md"])("%s has no open-questions section and records the owner approval", (f) => {
    const t = read(f);
    expect(t).not.toMatch(/Perguntas abertas/i);
    expect(t).toContain("Decisões aprovadas pelo dono em");
    expect(t).toContain("Limitações conhecidas e mitigações");
  });

  it("PRODUCT.md registers D1 to D9 and the headless decision", () => {
    const t = read("PRODUCT.md");
    for (let i = 1; i <= 9; i++) expect(t).toContain(`| D${i} |`);
    expect(t).toContain("| Headless |");
  });

  it("ACCEPTANCE.md quotes the owner's phrases exactly and every row has a status", () => {
    const t = read("docs/ACCEPTANCE.md");
    for (const q of [
      "webpage que lista editais recentemente abertos",
      "filtrando por carreira",
      "atualizando a lista a cada 6 horas",
      "arquitetura serverless otimizada para custos",
      "concurso (não licitação)",
      "recente = 30 dias",
      "classificação/coleta usando Kiro headless que tem tool de busca na web",
      "acessível e legível em iPhone",
    ]) {
      expect(t, q).toContain(`"${q}"`);
    }
    const rows = t.split("\n").filter((l) => /^\| [A-Z]\d+ \|/.test(l));
    expect(rows.length).toBeGreaterThan(30);
    for (const r of rows) {
      const cells = r.split("|").map((c) => c.trim());
      expect(cells.length, r).toBe(8);
      expect(cells[5], r).toMatch(/^(passou|parcial|não testado)$/);
      // Status must not be stronger than its own evidence.
      if (cells[5] === "passou") expect(cells[6], r).not.toMatch(/não testado|estimativa/i);
      if (cells[5] === "parcial") expect(cells[6], r).toMatch(/não testado|estimativa|não executad/i);
      expect(cells[4], r).not.toBe("");
    }
  });

  it("RED/GREEN: the status check rejects a passou row whose evidence says não testado, and accepts the same row as parcial", () => {
    const stronger = (status: string, evidence: string) => status === "passou" && /não testado|estimativa/i.test(evidence);
    expect(stronger("passou", "Template verificado. Disparo real: não testado")).toBe(true);
    expect(stronger("parcial", "Template verificado. Disparo real: não testado")).toBe(false);
    expect(stronger("passou", "269 passed")).toBe(false);
  });

  it("SECURITY.md states the residual CDK bootstrap risk instead of claiming there is no administrator path", () => {
    const t = read("SECURITY.md");
    expect(t).not.toContain("Nenhuma política usa");
    expect(t).toContain("deploy-role");
    expect(t).toMatch(/cfn-exec/);
    expect(t).toMatch(/risco residual/i);
    expect(t).toContain("feat/*");
  });

  it("PR_BODY.md keeps placeholders only for values known after the push", () => {
    expect(read("docs/PR_BODY.md")).toContain("pendente, preencher após push");
    expect(read("docs/ACCEPTANCE.md")).not.toContain("pendente, preencher");
  });
});
