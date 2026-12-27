import { VISIBLE_ORGAOS, makeEditais } from "./fixtures/data.js";
import { expect, test } from "./fixtures/test.js";

const PAYLOADS = {
  orgao: `<img src="https://evil.invalid/x.png" onerror="window.__pwned='orgao'">`,
  titulo: `<script>window.__pwned='titulo'</script>`,
  banca: `"><svg onload="window.__pwned='banca'">`,
  municipio: `<a href="javascript:window.__pwned='municipio'">clique</a>`,
};

test.describe("hostile data in editais.json", () => {
  test("markup renders as inert text, unsafe URLs are skipped with a visible count, the rest of the list survives", async ({ page, serve, rec }) => {
    const now = new Date();
    const base = makeEditais(now);
    const hostile = { ...base[0]!, id: "hostile-1", ...PAYLOADS, orgao: PAYLOADS.orgao, titulo: PAYLOADS.titulo, banca: PAYLOADS.banca, municipio: PAYLOADS.municipio };
    const badUrl = { ...base[1]!, id: "hostile-2", orgao: "Orgao com javascript url", urlOriginal: "javascript:window.__pwned='url'" };
    const dataUrl = { ...base[1]!, id: "hostile-3", orgao: "Orgao com data url", urlOriginal: "data:text/html,<script>window.__pwned='data'</script>" };
    await serve({ editais: { editais: [hostile, badUrl, dataUrl, ...base] } });
    await page.goto("/");

    const cards = page.locator("#lista > li.card");
    await expect(cards).toHaveCount(VISIBLE_ORGAOS.length + 1);

    // Markup is shown as text, never parsed.
    await expect(page.getByRole("heading", { name: PAYLOADS.orgao })).toBeVisible();
    await expect(page.getByText(PAYLOADS.titulo, { exact: true })).toBeVisible();
    await expect(page.locator("#lista").getByText(PAYLOADS.banca, { exact: false })).toBeVisible();
    await expect(page.locator("#lista").getByText(PAYLOADS.municipio, { exact: false })).toBeVisible();
    expect(await page.locator("#lista img, #lista svg, #lista script, #lista iframe").count()).toBe(0);

    // Nothing ran, and every link on the page is https.
    expect(await page.evaluate(() => (window as unknown as { __pwned?: string }).__pwned)).toBeUndefined();
    const hrefs = await page.locator("#lista a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h, h).toMatch(/^https:\/\//);
    await expect(page.getByText("Orgao com javascript url")).toHaveCount(0);
    await expect(page.getByText("Orgao com data url")).toHaveCount(0);

    // The two invalid items are skipped and the page says so.
    const notice = page.locator("#ignorados");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("2 concursos ignorados");
    await expect(page.locator("#count")).toHaveText(`${VISIBLE_ORGAOS.length + 1} concursos encontrados`);

    // No request left the origin and no console or network error: every response is recorded as METHOD URL STATUS.
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/editais\.json 200$/)).toBe(true);
    expect(rec.lines.some((l) => l.includes("evil.invalid"))).toBe(false);
  });

  test("a single invalid item does not blank the page (was: the whole list became an error)", async ({ page, serve }) => {
    const base = makeEditais(new Date());
    await serve({ editais: { editais: [{ ...base[0]!, id: "bad", urlOriginal: "javascript:alert(1)" }, ...base.slice(1)] } });
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await expect(page.locator("#ignorados")).toContainText("1 concurso ignorado");
    await expect(page.getByText("Não foi possível carregar os concursos")).toHaveCount(0);
  });

  test("when every item is invalid the page shows the error state", async ({ page, serve }) => {
    await serve({ editais: { editais: [{ id: 1 }, { id: 2 }] } });
    await page.goto("/");
    await expect(page.getByText("Não foi possível carregar os concursos")).toBeVisible();
  });
});
