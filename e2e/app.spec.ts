import AxeBuilder from "@axe-core/playwright";
import { HIDDEN_ORGAOS, VISIBLE_ORGAOS, makeEditais, makeMeta } from "./fixtures/data.js";
import { chip, closeFilters, expect, openFilters, test } from "./fixtures/test.js";

const cards = (page: import("@playwright/test").Page) => page.locator("#lista > li.card");

test.describe("lista", () => {
  test("renders recent editais, hides the not recent ones, header and notice", async ({ page, serve, rec }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page)).toHaveCount(VISIBLE_ORGAOS.length);
    for (const o of VISIBLE_ORGAOS) await expect(page.getByRole("heading", { name: o })).toBeVisible();
    for (const o of HIDDEN_ORGAOS) await expect(page.getByText(o)).toHaveCount(0);
    await expect(page.locator("#updated")).toHaveText(/^Atualizado em \d{2}\/\d{2} \d{2}:\d{2} \(horario de Brasilia\)$/);
    await expect(page.getByText("Agregador informativo, confira no edital oficial")).toBeVisible();
    await expect(page.locator("#count")).toHaveText("6 concursos encontrados");
    await expect(page.locator("#lista")).toHaveAttribute("aria-busy", "false");
    // Newest first: "ti-df" (1 day) before "edu-rj" (2 days).
    const orgaos = await page.locator("#lista h3.orgao").allTextContents();
    expect(orgaos[0]).toBe("Agencia Federal de Tecnologia");
    expect(orgaos[1]).toBe("Prefeitura de Niteroi");
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/editais\.json 200$/)).toBe(true);
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/meta\.json 200$/)).toBe(true);
  });

  test("card shows deadline, selo Novo, tags and a safe official link", async ({ page, serve }) => {
    const { now } = await serve();
    await page.goto("/");
    const first = cards(page).first();
    const ate = makeEditais(now)[0]!.inscricoesAte!;
    const [, mm, dd] = ate.split("-");
    await expect(first.getByText(`Inscricoes ate ${dd}/${mm}`)).toBeVisible();
    await expect(first.getByText("Novo", { exact: true })).toBeVisible();
    await expect(first.getByText("Tecnologia da informação")).toBeVisible();
    await expect(first.getByText("Banca Cebraspe, 40 vagas")).toBeVisible();
    const link = first.getByRole("link", { name: /Ver edital oficial/ });
    await expect(link).toHaveAttribute("href", "https://www.gov.br/exemplo/ti-df");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    // "Novo" only within 7 days: the 10 day old edital has no selo.
    await expect(cards(page).filter({ hasText: "Secretaria de Saude de Sao Paulo" }).getByText("Novo", { exact: true })).toHaveCount(0);
    // Last day and urgent deadline wording.
    await expect(cards(page).filter({ hasText: "Policia Civil" }).getByText("Hoje")).toBeVisible();
    await expect(cards(page).filter({ hasText: "Secretaria de Saude" }).getByText("dias para se inscrever")).toBeVisible();
  });

  test("legacy plain array editais.json is accepted", async ({ page, serve }) => {
    await serve({ editais: makeEditais(new Date()) });
    await page.goto("/");
    await expect(cards(page)).toHaveCount(VISIBLE_ORGAOS.length);
  });
});

test.describe("filtros", () => {
  test("multi-career filter uses OR, counts reflect UF, state goes to the URL and survives reload", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);

    // Counts with no filter: an edital with two careers counts in each.
    await expect(chip(page, "Tecnologia da informação")).toHaveText(/Tecnologia da informação\s*2/);
    await expect(chip(page, "Jurídica")).toHaveText(/Jurídica\s*2/);
    await expect(chip(page, "Administrativa")).toHaveText(/Administrativa\s*1/);

    await chip(page, "Tecnologia da informação").click();
    await chip(page, "Jurídica").click();
    await expect(chip(page, "Jurídica")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#count")).toHaveText("4 concursos encontrados");
    await expect(page).toHaveURL(/\?carreira=tecnologia-informacao,juridica$/);

    await page.locator("#uf").selectOption("SP");
    await expect(page).toHaveURL(/\?carreira=tecnologia-informacao,juridica&uf=SP$/);
    await expect(page.locator("#count")).toHaveText("1 concurso encontrado");
    await expect(page.locator("#lista h3.orgao")).toHaveText(["Prodesp Exemplo"]);
    // Counts reflect UF but ignore the career selection: SP has 1 TI and 1 saude, 0 juridica.
    await expect(chip(page, "Tecnologia da informação")).toHaveText(/informação\s*1 concurso$/);
    await expect(chip(page, "Jurídica")).toHaveText(/Jurídica\s*0 concursos$/);

    await page.reload();
    await openFilters(page);
    await expect(page).toHaveURL(/\?carreira=tecnologia-informacao,juridica&uf=SP$/);
    await expect(chip(page, "Tecnologia da informação")).toHaveAttribute("aria-pressed", "true");
    await expect(chip(page, "Jurídica")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#uf")).toHaveValue("SP");
    await expect(page.locator("#count")).toHaveText("1 concurso encontrado");
  });

  test("esfera combines with careers and URL read on load applies before interaction", async ({ page, serve }) => {
    await serve();
    await page.goto("/?carreira=juridica&esfera=federal");
    await expect(page.locator("#lista h3.orgao")).toHaveText(["Tribunal Regional Exemplo"]);
    await openFilters(page);
    await expect(page.locator("#esfera")).toHaveValue("federal");
    await expect(chip(page, "Jurídica")).toHaveAttribute("aria-pressed", "true");
  });

  test("URL updates with replaceState: no extra history entries", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    const before = await page.evaluate(() => history.length);
    await openFilters(page);
    await chip(page, "Saúde").click();
    await chip(page, "Saúde").click();
    await chip(page, "Saúde").click();
    expect(await page.evaluate(() => history.length)).toBe(before);
    await expect(page).toHaveURL(/\?carreira=saude$/);
  });

  test("keyboard: chip toggles with Space and Enter and focus is visible", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    const c = chip(page, "Saúde");
    await c.focus();
    await page.keyboard.press("Space");
    await expect(c).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Enter");
    await expect(c).toHaveAttribute("aria-pressed", "false");
    await c.focus();
    const outline = await c.evaluate((n) => getComputedStyle(n).outlineStyle + " " + getComputedStyle(n).outlineWidth);
    expect(outline).toBe("solid 3px");
  });
});

test.describe("estados", () => {
  test("empty state explains and clears filters", async ({ page, serve }) => {
    await serve();
    await page.goto("/?carreira=saude&uf=DF");
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    await expect(page.locator("#count")).toHaveText("Nenhum concurso encontrado");
    await expect(cards(page)).toHaveCount(0);
    await page.locator("#state").getByRole("button", { name: "Limpar filtros" }).click();
    await expect(cards(page)).toHaveCount(6);
    await expect(page).toHaveURL(/\/$/);
  });

  test("empty dataset shows the empty message without a clear button", async ({ page, serve }) => {
    await serve({ editais: { editais: [] } });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Nenhum concurso recente por aqui" })).toBeVisible();
    await expect(page.locator("#state").getByRole("button")).toHaveCount(0);
  });

  test("error state on HTTP 500, with retry that recovers", async ({ page, serve, rec }) => {
    rec.allow(/\/editais\.json$/, 500);
    let fail = true;
    const now = new Date();
    await serve({
      editaisHandler: (route) =>
        fail
          ? route.fulfill({ status: 500, contentType: "text/plain", body: "boom" })
          : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ editais: makeEditais(now) }) }),
    });
    await page.goto("/");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Não foi possível carregar os concursos");
    await expect(alert).toContainText("(500)");
    await expect(cards(page)).toHaveCount(0);
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/editais\.json 500$/)).toBe(true);
    fail = false;
    await alert.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(cards(page)).toHaveCount(6);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("error state when the JSON does not match the schema", async ({ page, serve }) => {
    await serve({ editais: { editais: [{ id: "x", titulo: "sem campos obrigatorios" }] } });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("formato inesperado");
    await expect(page.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
  });

  test("error state when meta.json is invalid", async ({ page, serve }) => {
    await serve({ meta: { generatedAt: "ontem" } });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("formato inesperado");
  });

  test("loading state: skeleton and aria-busy until data arrives", async ({ page, serve }) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const now = new Date();
    await serve({
      editaisHandler: async (route) => {
        await gate;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ editais: makeEditais(now) }) });
      },
    });
    await page.goto("/");
    await expect(page.getByText("Carregando concursos")).toBeVisible();
    await expect(page.locator("#lista")).toHaveAttribute("aria-busy", "true");
    await expect(page.locator("#lista li.skeleton")).toHaveCount(3);
    release();
    await expect(cards(page)).toHaveCount(6);
    await expect(page.locator("#lista")).toHaveAttribute("aria-busy", "false");
    await expect(page.getByText("Carregando concursos")).toHaveCount(0);
  });

  test("stale state: banner is visible and the list is still shown", async ({ page, serve }) => {
    const now = new Date();
    await serve({ meta: makeMeta(now, { lastSuccessAt: new Date(now.getTime() - 13 * 3_600_000).toISOString() }) });
    await page.goto("/");
    await expect(page.getByText("Dados podem estar desatualizados")).toBeVisible();
    await expect(cards(page)).toHaveCount(6);
  });

  test("fresh data shows no stale banner (11h59 is not stale)", async ({ page, serve }) => {
    const now = new Date();
    await serve({ meta: makeMeta(now, { lastSuccessAt: new Date(now.getTime() - (12 * 60 - 1) * 60_000).toISOString() }) });
    await page.goto("/");
    await expect(cards(page)).toHaveCount(6);
    await expect(page.getByText("Dados podem estar desatualizados")).toHaveCount(0);
  });

  test("sample state: banner says the data is not real", async ({ page, serve }) => {
    const now = new Date();
    await serve({ meta: makeMeta(now, { sample: true, banner: "DADOS DE AMOSTRA: os itens abaixo sao ficticios e nao representam editais reais." }) });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Dados de amostra, nao sao editais reais" })).toBeVisible();
    await expect(page.getByText("os itens abaixo sao ficticios")).toBeVisible();
  });
});

test.describe("entrega", () => {
  test("favicon and apple-touch-icon respond 200", async ({ page, serve, rec }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page).first()).toBeVisible();
    const icon = await page.locator('link[rel="icon"]').getAttribute("href");
    const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
    expect(icon).toBe("favicon.svg");
    expect(touch).toBe("apple-touch-icon.png");
    // Headless Chromium does not fetch the page icon by itself, so the page requests it (same origin,
    // allowed by the CSP) and the recorder logs METHOD URL STATUS for each.
    const fetched = await page.evaluate(async (hrefs) => {
      const out: { href: string; status: number; type: string }[] = [];
      for (const href of hrefs) {
        const res = await fetch(href);
        out.push({ href, status: res.status, type: res.headers.get("content-type") ?? "" });
      }
      return out;
    }, [icon!, touch!]);
    expect(fetched.map((f) => f.status)).toEqual([200, 200]);
    expect(fetched[0]!.type).toContain("image/svg+xml");
    expect(fetched[1]!.type).toContain("image/png");
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/favicon\.svg 200$/)).toBe(true);
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/apple-touch-icon\.png 200$/)).toBe(true);
  });

  test("no inline script, no inline handlers, CSP present, nothing leaves the origin", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page).first()).toBeVisible();
    const info = await page.evaluate(() => ({
      inlineScripts: [...document.scripts].filter((s) => !s.src).length,
      handlers: [...document.querySelectorAll("*")].filter((n) => [...n.attributes].some((a) => a.name.startsWith("on"))).length,
      styleAttrs: document.querySelectorAll("[style]").length,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "",
    }));
    expect(info.inlineScripts).toBe(0);
    expect(info.handlers).toBe(0);
    expect(info.csp).toContain("default-src 'none'");
    // The recorder (rec) fails the test on any request outside the origin.
  });
});

test.describe("acessibilidade (axe, WCAG 2.2 AA)", () => {
  const scan = async (page: import("@playwright/test").Page) => {
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    return results;
  };

  test("loaded list with filters open", async ({ page, serve }) => {
    await serve();
    await page.goto("/?carreira=juridica");
    await expect(cards(page).first()).toBeVisible();
    await openFilters(page);
    await scan(page);
    await closeFilters(page);
    await scan(page);
  });

  test("stale and sample banners", async ({ page, serve }) => {
    const now = new Date();
    await serve({ meta: makeMeta(now, { sample: true, banner: "DADOS DE AMOSTRA: fictícios.", lastSuccessAt: null }) });
    await page.goto("/");
    await expect(page.getByText("Dados podem estar desatualizados")).toBeVisible();
    await scan(page);
  });

  test("error and empty states", async ({ page, serve, rec }) => {
    rec.allow(/\/meta\.json$/, 503);
    await serve({ metaHandler: (r) => r.fulfill({ status: 503, body: "x" }) });
    await page.goto("/");
    await expect(page.getByRole("alert")).toBeVisible();
    await scan(page);
  });

  test("empty filter state", async ({ page, serve }) => {
    await serve();
    await page.goto("/?carreira=saude&uf=DF");
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    await scan(page);
  });
});
