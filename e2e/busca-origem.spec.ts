import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { BUSCA_FONTE_DOMINIO, BUSCA_FONTE_URL, makeEditaisComBusca, makeMeta } from "./fixtures/data.js";
import { expect, test } from "./fixtures/test.js";

/**
 * Real Chromium. Fixture: the Prodesp card holds FAKE values labelled as found by the web search (origem busca);
 * the other cards are edital origin or legacy. The search output here is invented for the test.
 */
const OFFICIAL = /edital oficial/i;
const cards = (page: Page) => page.locator("#lista > li.card");
const card = (page: Page, orgao: string) => cards(page).filter({ has: page.getByRole("heading", { name: orgao }) });
const campo = (c: Locator, id: string) => c.locator(`[data-campo="${id}"]`);

async function open(page: Page, serve: (s?: { editais?: unknown; meta?: unknown }) => Promise<{ now: Date }>) {
  const now = new Date();
  await serve({ editais: { editais: makeEditaisComBusca(now) }, meta: makeMeta(now) });
  await page.goto("/");
  await expect(cards(page)).toHaveCount(6);
}

test.describe("origem busca vs edital no card", () => {
  test("campo preenchido via busca mostra 'Via busca na web', a fonte (só o domínio) e 'confira no edital'", async ({ page, serve }) => {
    await open(page, serve);
    const c = card(page, "Prodesp Exemplo");
    const insc = campo(c, "inscricoes");
    await expect(insc).toContainText("Via busca na web");
    await expect(insc.locator(".linha").first()).toContainText(/Até \d{2}\/\d{2}\/\d{4}/);
    const fonte = insc.getByRole("link", { name: /Fonte: /i });
    await expect(fonte).toHaveText(new RegExp(`^Fonte: ${BUSCA_FONTE_DOMINIO.replace(/\./g, "\\.")}`));
    await expect(fonte).toHaveAttribute("href", BUSCA_FONTE_URL);
    await expect(fonte).toHaveAttribute("target", "_blank");
    await expect(fonte).toHaveAttribute("rel", "noopener noreferrer");
    await expect(fonte).not.toHaveAccessibleName(OFFICIAL);
    await expect(c.locator(".ia-nota")).toHaveText(/confira no edital/i);
  });

  test("busca nao_confirmado mostra 'Não confirmado' junto da origem; campo sem fonte continua 'Não extraído'", async ({ page, serve }) => {
    await open(page, serve);
    const c = card(page, "Prodesp Exemplo");
    const taxa = campo(c, "taxa");
    await expect(taxa).toContainText("Via busca na web");
    await expect(taxa).toContainText("Não confirmado");
    await expect(taxa).toContainText("R$ 88,00");
    for (const id of ["prova", "isencao", "remuneracao"]) {
      await expect(campo(c, id), id).toHaveText(/Não extraído/);
      await expect(campo(c, id), id).not.toContainText("Via busca na web");
    }
  });

  test("campos do edital não são marcados como busca", async ({ page, serve }) => {
    await open(page, serve);
    const c = card(page, "Agencia Federal de Tecnologia");
    await expect(c).not.toContainText("Via busca na web");
    await expect(c.getByRole("link", { name: /Fonte: /i })).toHaveCount(0);
    await expect(card(page, "Policia Civil de Minas Gerais")).not.toContainText("Via busca na web");
    await expect(cards(page).filter({ hasText: "Via busca na web" })).toHaveCount(1);
  });

  test("exatamente 1 link /edital oficial/i por card (o link da fonte não conta)", async ({ page, serve }) => {
    await open(page, serve);
    const n = await cards(page).count();
    for (let i = 0; i < n; i++) {
      const orgao = (await cards(page).nth(i).locator("h3.orgao").textContent()) ?? "";
      await expect(cards(page).nth(i).getByRole("link", { name: OFFICIAL }), orgao).toHaveCount(1);
    }
    const names = await card(page, "Prodesp Exemplo").evaluate((n) => [...n.querySelectorAll("a")].map((a) => (a.textContent ?? "").replace(/\s+/g, " ").trim()));
    expect(names.filter((t) => OFFICIAL.test(t))).toHaveLength(1);
    expect(names.filter((t) => /^Fonte: /.test(t)).length).toBeGreaterThan(0);
  });

  test("axe sem violações no card com origem busca", async ({ page, serve }) => {
    await open(page, serve);
    const results = await new AxeBuilder({ page }).include("#lista").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });

  test("alvos de toque >= 44px e texto >= 16px no card com busca", async ({ page, serve }) => {
    await open(page, serve);
    const c = card(page, "Prodesp Exemplo");
    const report = await c.evaluate((root) => {
      const small: string[] = [];
      for (const t of root.querySelectorAll<HTMLElement>("a[href], button")) {
        const r = t.getBoundingClientRect();
        if (r.width < 44 || r.height < 44) small.push(`${t.tagName} ${(t.textContent ?? "").trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      const tiny: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const p = n.parentElement;
        if (!p || !n.textContent?.trim()) continue;
        const box = p.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        if (parseFloat(getComputedStyle(p).fontSize) < 16) tiny.push(`${p.className} ${getComputedStyle(p).fontSize}`);
      }
      return { small, tiny };
    });
    expect(report.small).toEqual([]);
    expect(report.tiny).toEqual([]);
  });

  test("sem emoji na origem (texto simples)", async ({ page, serve }) => {
    await open(page, serve);
    const text = (await campo(card(page, "Prodesp Exemplo"), "inscricoes").textContent()) ?? "";
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  test("dados antigos (sem origem) continuam renderizando como antes", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page)).toHaveCount(6);
    await expect(page.locator("#lista")).not.toContainText("Via busca na web");
  });
});
