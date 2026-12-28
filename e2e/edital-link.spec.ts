import type { Page } from "@playwright/test";
import { makeEditais } from "./fixtures/data.js";
import { chip, expect, openFilters, test } from "./fixtures/test.js";

/**
 * Owner-reported bug: "o botão de edital oficial aparece duas vezes em cada publicação, exceto a primeira".
 * The check counts, PER CARD of the whole rendered list, the links whose accessible name matches /edital oficial/i
 * and requires exactly one, with the right destination, new-tab attributes and an accessible name with the orgão.
 * The fixture list exercises fully extracted, partial, unconfirmed, failed and legacy-without-extraction cards.
 */
const OFFICIAL = /edital oficial/i;

async function expectOneOfficialLinkPerCard(page: Page, expectedCards: number, label: string): Promise<void> {
  const cards = page.locator("#lista > li.card");
  await expect(cards, `${label}: rendered cards`).toHaveCount(expectedCards);
  const seen = await cards.evaluateAll((nodes) =>
    nodes.map((n) => ({
      orgao: n.querySelector("h3.orgao")?.textContent ?? "?",
      links: [...n.querySelectorAll("a")].map((a) => ({
        text: (a.textContent ?? "").replace(/\s+/g, " ").trim(),
        href: a.getAttribute("href") ?? "",
        target: a.getAttribute("target") ?? "",
        rel: a.getAttribute("rel") ?? "",
      })),
    })),
  );
  const officialRe = new RegExp(OFFICIAL.source, "i");
  const counts = seen.map((c) => `${c.orgao}: ${c.links.filter((l) => officialRe.test(l.text)).length}`);
  const bad = seen.filter((c) => c.links.filter((l) => officialRe.test(l.text)).length !== 1);
  expect(bad.map((c) => `${c.orgao}: ${c.links.filter((l) => officialRe.test(l.text)).length} links de edital oficial`), `${label}: expected exactly 1 per card. Counts per card -> ${counts.join(" | ")}`).toEqual([]);

  const urls = new Map(makeEditais(new Date()).map((e) => [e.orgao, e.urlOriginal]));
  for (const c of seen) {
    const l = c.links.find((x) => officialRe.test(x.text))!;
    expect(l.text, `${label}: ${c.orgao} name`).toBe(`Ver edital oficial de ${c.orgao}, abre em nova aba`);
    expect(l.href, `${label}: ${c.orgao} href`).toBe(urls.get(c.orgao));
    expect(l.target, `${label}: ${c.orgao} target`).toBe("_blank");
    expect(l.rel, `${label}: ${c.orgao} rel`).toBe("noopener noreferrer");
  }
  // The accessible name Playwright computes, per card, as the user's assistive technology sees it.
  for (let i = 0; i < expectedCards; i++) {
    const orgao = (await cards.nth(i).locator("h3.orgao").textContent()) ?? "";
    await expect(cards.nth(i).getByRole("link", { name: OFFICIAL }), `${label}: ${orgao} accessible links`).toHaveCount(1);
    await expect(cards.nth(i).getByRole("link", { name: OFFICIAL })).toHaveAccessibleName(new RegExp(`${orgao}.*abre em nova aba`));
  }
}

test.describe("um único link de edital oficial por card", () => {
  test("list without filters: exactly 1 per card, in every card including the first", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expectOneOfficialLinkPerCard(page, 6, "sem filtros");
  });

  test("filters from the URL (estado + nível, then nível alone): exactly 1 per card", async ({ page, serve }) => {
    await serve();
    await page.goto("/?uf=DF&nivel=superior");
    await expectOneOfficialLinkPerCard(page, 2, "uf=DF&nivel=superior");
    await page.goto("/?uf=SP");
    await expectOneOfficialLinkPerCard(page, 2, "uf=SP");
    await page.goto("/?nivel=superior");
    await expectOneOfficialLinkPerCard(page, 5, "nivel=superior");
  });

  test("filter by clicking a carreira chip, then clearing it: exactly 1 per card", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    await chip(page, "Jurídica").click();
    await expectOneOfficialLinkPerCard(page, 2, "chip Jurídica");
    await chip(page, "Jurídica").click();
    await expectOneOfficialLinkPerCard(page, 6, "chip Jurídica desligado");
  });
});
