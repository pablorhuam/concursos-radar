import { chip, expect, openFilters, test } from "./fixtures/test.js";

test.describe("iPhone 13 (Chromium com viewport e user agent de iPhone)", () => {
  test("viewport-fit=cover and safe-area insets are declared", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
    const href = await page.locator('link[rel="stylesheet"]').getAttribute("href");
    const css = await (await page.request.get(href ?? "/styles.css")).text();
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).toContain("env(safe-area-inset-left)");
    expect(css).toContain("env(safe-area-inset-right)");
    expect(css).toContain("env(safe-area-inset-top)");
  });

  test("every interactive target is at least 44x44 and visible text is at least 16px", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await openFilters(page);
    const report = await page.evaluate(() => {
      const small: string[] = [];
      const targets = document.querySelectorAll<HTMLElement>("a[href], button, select, input, [role=button]");
      for (const t of targets) {
        const r = t.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.width < 44 || r.height < 44) small.push(`${t.tagName}#${t.id || t.textContent?.trim().slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      const tiny: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const parent = n.parentElement;
        if (!parent || !n.textContent?.trim()) continue;
        const cs = getComputedStyle(parent);
        const box = parent.getBoundingClientRect();
        if (cs.display === "none" || box.width <= 1 || box.height <= 1) continue; // visually hidden (sr)
        if (parseFloat(cs.fontSize) < 16) tiny.push(`${parent.tagName}.${parent.className} ${cs.fontSize}`);
      }
      return { small, tiny, count: targets.length };
    });
    expect(report.count).toBeGreaterThan(8);
    expect(report.small, "targets under 44px").toEqual([]);
    expect(report.tiny, "text under 16px").toEqual([]);
  });

  test("select inputs use 16px so Safari does not zoom on focus", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    for (const id of ["#uf", "#esfera"]) {
      expect(await page.locator(id).evaluate((n) => parseFloat(getComputedStyle(n).fontSize))).toBeGreaterThanOrEqual(16);
    }
  });

  test("filters are a bottom sheet in the thumb zone, Escape closes it and returns focus", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    const toggle = page.locator("#filtros-toggle");
    const vp = page.viewportSize()!;
    const box = (await toggle.boundingBox())!;
    expect(box.y + box.height / 2).toBeGreaterThan(vp.height * 0.75);
    await expect(page.locator("#filtros")).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#filtros")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#filtros")).toBeHidden();
    await expect(toggle).toBeFocused();
    await toggle.click();
    await chip(page, "Saúde").click();
    await expect(toggle).toContainText("1");
    await expect(page.locator("#fechar")).toHaveText("Ver 1 concurso");
    await page.locator("#fechar").click();
    await expect(page.locator("#filtros")).toBeHidden();
    await expect(page.locator("#lista > li.card")).toHaveCount(1);
  });

  test("new filter controls (cargo, nível, cidade, órgão, escolaridade) are thumb sized, 16px and inside the sheet", async ({ page, serve }) => {
    await serve();
    await page.goto("/?nivel=superior");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await openFilters(page);
    const vp = page.viewportSize()!;
    for (const sel of ["#cargo", "#cidade", "#orgao", "#escolaridade", '[data-nivel="superior"]', '[data-nivel="fundamental"]', "#limpar", "#fechar"]) {
      const loc = page.locator(sel);
      await loc.scrollIntoViewIfNeeded();
      const box = (await loc.boundingBox())!;
      expect(box.height, `${sel} height`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${sel} width`).toBeGreaterThanOrEqual(44);
      expect(box.x, `${sel} left edge`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${sel} right edge`).toBeLessThanOrEqual(vp.width);
      expect(await loc.evaluate((n) => parseFloat(getComputedStyle(n).fontSize)), `${sel} font`).toBeGreaterThanOrEqual(16);
    }
    // The sheet scrolls on its own and keeps the page behind from scrolling sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("the five-field block and its official link are readable and tappable on a phone", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    const c = page.locator("#lista > li.card").filter({ hasText: "Secretaria de Saude de Sao Paulo" });
    await expect(c.locator("dt")).toHaveCount(5);
    const link = c.getByRole("link", { name: /Ver edital oficial/ });
    const box = (await link.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    for (const dd of await c.locator("dd").all()) {
      const b = (await dd.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("no horizontal scroll at 390px wide", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
