import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { day, makeEditais, makeMeta } from "./fixtures/data.js";
import { chip, closeFilters, expect, openFilters, test } from "./fixtures/test.js";

const cards = (page: Page) => page.locator("#lista > li.card");
const card = (page: Page, orgao: string) => cards(page).filter({ has: page.getByRole("heading", { name: orgao }) });
const orgaos = (page: Page) => page.locator("#lista h3.orgao");
const br = (iso: string) => iso.split("-").reverse().join("/");
const campo = (c: ReturnType<typeof card>, id: string) => c.locator(`[data-campo="${id}"]`);
const nivelChip = (page: Page, nome: string) => page.getByRole("button", { name: new RegExp(`^${nome} \\d+`) });

const scan = async (page: Page) => {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
};

/** Fixture of the 6 visible editais: ti-df (DF, TI+adm, superior+medio, Brasilia/Taguatinga), jur-df (DF, juridica),
 * saude-sp (SP), pol-mg (MG, juridica+policial, superior+medio), ti-sp (SP, TI, "Nível técnico"), edu-rj (RJ, Niteroi). */
test.describe("filtros por cargo, nível, escolaridade, cidade, estado e órgão", () => {
  test("combined: nível + estado + órgão + cargo narrow the list, counts follow, URL survives reload", async ({ page, serve, rec }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page)).toHaveCount(6);
    await openFilters(page);

    // Counts per nível with no other filter.
    await expect(nivelChip(page, "Superior")).toHaveText(/Superior\s*5/);
    await expect(nivelChip(page, "Médio")).toHaveText(/Médio\s*2/);
    await expect(nivelChip(page, "Técnico")).toHaveText(/Técnico\s*1/);
    await expect(nivelChip(page, "Fundamental")).toHaveText(/Fundamental\s*0/);

    await nivelChip(page, "Superior").click();
    await expect(page.locator("#count")).toHaveText("5 concursos encontrados");
    await expect(page).toHaveURL(/\?nivel=superior$/);

    await page.locator("#uf").selectOption("DF");
    await expect(page.locator("#count")).toHaveText("2 concursos encontrados");

    await page.locator("#orgao").selectOption("Agencia Federal de Tecnologia");
    await expect(page.locator("#count")).toHaveText("1 concurso encontrado");

    await page.locator("#cargo").fill("Tecnologia");
    await expect(orgaos(page)).toHaveText(["Agencia Federal de Tecnologia"]);
    await expect(page).toHaveURL(/\?uf=DF&cargo=Tecnologia&nivel=superior&orgao=Agencia%20Federal%20de%20Tecnologia$/);

    // A cargo text that does not match anything gives the empty state and the clear action.
    await page.locator("#cargo").fill("zzzz");
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    await page.locator("#cargo").fill("Tecnologia");
    await expect(cards(page)).toHaveCount(1);

    const url = page.url();
    await page.reload();
    await openFilters(page);
    expect(page.url()).toBe(url);
    await expect(orgaos(page)).toHaveText(["Agencia Federal de Tecnologia"]);
    await expect(nivelChip(page, "Superior")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#uf")).toHaveValue("DF");
    await expect(page.locator("#orgao")).toHaveValue("Agencia Federal de Tecnologia");
    await expect(page.locator("#cargo")).toHaveValue("Tecnologia");
    if (await page.locator("#filtros-toggle").isVisible()) await expect(page.locator("#filtros-ativos")).toHaveText("4");

    // Limpar filtros clears everything, including the text field and the URL.
    await page.locator("#limpar").click();
    await expect(cards(page)).toHaveCount(6);
    await expect(page.locator("#cargo")).toHaveValue("");
    await expect(page.locator("#uf")).toHaveValue("");
    await expect(page.locator("#orgao")).toHaveValue("");
    await expect(nivelChip(page, "Superior")).toHaveAttribute("aria-pressed", "false");
    await expect(page).toHaveURL(/\/$/);
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/editais\.json 200$/)).toBe(true);
  });

  test("cargo alone: accent and case insensitive, every word must match", async ({ page, serve }) => {
    await serve();
    await page.goto("/?cargo=JURÍDICA");
    await expect(orgaos(page)).toHaveText(["Tribunal Regional Exemplo", "Policia Civil de Minas Gerais"]);
    await page.goto("/?cargo=juridica%20zzz");
    await expect(page.locator("#count")).toHaveText("Nenhum concurso encontrado");
  });

  test("nível alone, with OR inside: legacy text 'Nível técnico' and 'Ensino médio' map to the chips", async ({ page, serve }) => {
    await serve();
    await page.goto("/?nivel=tecnico");
    await expect(orgaos(page)).toHaveText(["Prodesp Exemplo"]);
    await page.goto("/?nivel=tecnico,medio");
    await expect(orgaos(page)).toHaveText(["Agencia Federal de Tecnologia", "Prodesp Exemplo", "Policia Civil de Minas Gerais"]);
  });

  test("escolaridade alone", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    await expect(page.locator("#escolaridade option")).toHaveText(["Todas", "Ensino médio (1)", "Nível técnico (1)", "Superior (5)"]);
    await page.locator("#escolaridade").selectOption("Ensino médio");
    await expect(orgaos(page)).toHaveText(["Policia Civil de Minas Gerais"]);
    await expect(page).toHaveURL(/\?escolaridade=Ensino%20m%C3%A9dio$/);
  });

  test("cidade depends on estado, comes from the confirmed extraction and the legacy municipio", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    await expect(page.locator("#cidade option")).toHaveText(["Todas", "Brasilia (1)", "Niteroi (1)", "Taguatinga (1)"]);
    await page.locator("#uf").selectOption("DF");
    await expect(page.locator("#cidade option")).toHaveText(["Todas", "Brasilia (1)", "Taguatinga (1)"]);
    await page.locator("#cidade").selectOption("Taguatinga");
    await expect(orgaos(page)).toHaveText(["Agencia Federal de Tecnologia"]);
    await expect(page).toHaveURL(/\?uf=DF&cidade=Taguatinga$/);
    // Changing to a state without that city drops the city instead of showing an impossible combination.
    await page.locator("#uf").selectOption("RJ");
    await expect(page.locator("#cidade")).toHaveValue("");
    await expect(page).toHaveURL(/\?uf=RJ$/);
    await page.locator("#cidade").selectOption("Niteroi");
    await expect(orgaos(page)).toHaveText(["Prefeitura de Niteroi"]);
  });

  test("órgão alone, from the URL, accent and case insensitive; option counts follow the other filters", async ({ page, serve }) => {
    await serve();
    await page.goto("/?orgao=policia%20civil%20de%20minas%20gerais");
    await expect(orgaos(page)).toHaveText(["Policia Civil de Minas Gerais"]);
    await openFilters(page);
    await expect(page.locator("#orgao")).toHaveValue("Policia Civil de Minas Gerais");
    await page.goto("/?uf=SP");
    await openFilters(page);
    await expect(page.locator("#orgao option", { hasText: "Prodesp Exemplo" })).toHaveText("Prodesp Exemplo (1)");
    await expect(page.locator("#orgao option", { hasText: "Prefeitura de Niteroi" })).toHaveText("Prefeitura de Niteroi (0)");
  });

  test("combines with the existing carreira and esfera filters", async ({ page, serve }) => {
    await serve();
    await page.goto("/?carreira=tecnologia-informacao&esfera=estadual&nivel=tecnico");
    await expect(orgaos(page)).toHaveText(["Prodesp Exemplo"]);
    await openFilters(page);
    await expect(chip(page, "Tecnologia da informação")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#esfera")).toHaveValue("estadual");
    await expect(nivelChip(page, "Técnico")).toHaveAttribute("aria-pressed", "true");
  });

  test("hostile and invalid values in the URL are ignored safely and never run", async ({ page, serve }) => {
    await serve();
    const evil = encodeURIComponent('"><img src=x onerror=window.__pwn=1>');
    await page.goto(`/?nivel=nope,superior&uf=zz9&esfera=x&cargo=${evil}&cidade=%25&orgao=%00`);
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn)).toBeUndefined();
    await expect(page.locator("#cargo")).toHaveValue('"><img src=x onerror=window.__pwn=1>');
    await page.locator("#state").getByRole("button", { name: "Limpar filtros" }).click();
    await expect(cards(page)).toHaveCount(6);
  });

  test("keyboard: type in cargo, pick órgão with the keyboard, chips with Space", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await openFilters(page);
    await page.locator("#cargo").focus();
    await page.keyboard.type("saude");
    await expect(orgaos(page)).toHaveText(["Secretaria de Saude de Sao Paulo"]);
    await page.locator("#cargo").fill("");
    const orgao = page.locator("#orgao");
    await orgao.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#count")).toHaveText("1 concurso encontrado");
    const n = nivelChip(page, "Médio");
    await n.focus();
    await page.keyboard.press("Space");
    await expect(n).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("cinco campos por edital", () => {
  test("a fully extracted edital shows the five items in pt-BR, with the AI note and no official-link nag", async ({ page, serve }) => {
    const { now } = await serve();
    await page.goto("/");
    const c = card(page, "Agencia Federal de Tecnologia");
    await expect(c.locator("dt")).toHaveText(["Inscrições", "Prova", "Taxa de inscrição", "Isenção da taxa", "Remuneração"]);
    await expect(campo(c, "inscricoes").locator("dd")).toHaveText(`De ${br(day(now, -1))} a ${br(day(now, 20))}`);
    await expect(campo(c, "prova").locator("dd")).toHaveText(br(day(now, 60)));
    await expect(campo(c, "taxa").locator("dd")).toHaveText("R$ 70,00 a R$ 130,00");
    await expect(campo(c, "isencao").locator("dd")).toHaveText(`De ${br(day(now, -1))} a ${br(day(now, 3))}`);
    await expect(campo(c, "remuneracao").locator("dd")).toHaveText("R$ 4.500,00 a R$ 12.000,00");
    await expect(c.getByText("Extraído por IA, confira no edital")).toHaveCount(1);
    await expect(c.getByText("Não extraído")).toHaveCount(0);
    await expect(c.getByText("Não confirmado")).toHaveCount(0);
    await expect(c.getByRole("link", { name: /edital oficial/i })).toHaveCount(1);
    await expect(c.locator(".btn-link.conferir")).toHaveCount(0);
  });

  test("unconfirmed values keep the value, say so, and point to the official edital", async ({ page, serve }) => {
    const { now } = await serve();
    await page.goto("/");
    const c = card(page, "Secretaria de Saude de Sao Paulo");
    await expect(campo(c, "taxa").locator("dd")).toContainText("R$ 60,00");
    await expect(campo(c, "taxa").locator("dd")).toContainText("Não confirmado");
    await expect(campo(c, "taxa").locator("dd")).toContainText("Confira no edital");
    await expect(campo(c, "remuneracao").locator("dd")).toContainText("R$ 3.000,00 a R$ 4.000,00");
    await expect(campo(c, "remuneracao").locator("dd")).toContainText("Não confirmado");
    // The legacy deadline reported by the source is shown as is, not as unconfirmed.
    await expect(campo(c, "inscricoes").locator("dd")).toHaveText(`Até ${br(day(now, 2))}`);
    // Not reported at all: honest label, no invented value.
    await expect(campo(c, "prova").locator("dd")).toHaveText("Não extraído");
    await expect(campo(c, "isencao").locator("dd")).toHaveText("Não extraído");
    await expect(c.getByRole("link", { name: /edital oficial/i })).toHaveCount(1);
    const link = c.getByRole("link", { name: /Ver edital oficial/ });
    await expect(link).toHaveClass(/conferir/);
    await expect(link).toHaveAttribute("href", "https://www.gov.br/exemplo/saude-sp");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(link).toHaveAttribute("target", "_blank");
  });

  test("partial extraction: confirmed dates show, the rest is 'Não extraído'", async ({ page, serve }) => {
    const { now } = await serve();
    await page.goto("/");
    const c = card(page, "Tribunal Regional Exemplo");
    await expect(campo(c, "inscricoes").locator("dd")).toHaveText(`Até ${br(day(now, 10))}`);
    await expect(campo(c, "prova").locator("dd")).toHaveText(br(day(now, 50)));
    await expect(campo(c, "taxa").locator("dd")).toHaveText("Não extraído");
    await expect(campo(c, "remuneracao").locator("dd")).toHaveText("Não extraído");
  });

  test("extraction failed (nao_extraido): four 'Não extraído' plus the source's own deadline, with the official link", async ({ page, serve }) => {
    const { now } = await serve();
    await page.goto("/");
    const c = card(page, "Policia Civil de Minas Gerais");
    await expect(c.getByText("Não extraído", { exact: true })).toHaveCount(4);
    await expect(campo(c, "inscricoes").locator("dd")).toHaveText(`Até ${br(day(now, 0))}`);
    await expect(c.getByText("Extraído por IA, confira no edital")).toHaveCount(0);
    await expect(c.getByRole("link", { name: /Ver edital oficial/ })).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("old data without any extraction field renders and filters exactly like before, with 'Não extraído' placeholders", async ({ page, serve, rec }) => {
    const now = new Date();
    const legacy = JSON.parse(JSON.stringify(makeEditais(now))) as Record<string, unknown>[];
    for (const e of legacy) for (const k of ["extracao", "extracaoStatus", "extraidoEm", "modelo", "extracaoTentativas", "extracaoMotivo"]) delete e[k];
    // Both published shapes: the bare array (legacy) and the envelope.
    await serve({ editais: legacy });
    await page.goto("/?nivel=superior");
    await expect(cards(page).first()).toBeVisible();
    await expect(cards(page)).toHaveCount(5);
    const c = card(page, "Agencia Federal de Tecnologia");
    await expect(c.getByText("Não extraído", { exact: true })).toHaveCount(4);
    await expect(campo(c, "inscricoes").locator("dd")).toHaveText(`Até ${br(day(now, 20))}`);
    await expect(c.getByText("Extraído por IA, confira no edital")).toHaveCount(0);
    await expect(c.getByRole("link", { name: /Ver edital oficial/ })).toBeVisible();
    // Every filter still opens and filters on legacy data (cidade only from the legacy municipio).
    await page.goto("/?cidade=Niteroi");
    await expect(orgaos(page)).toHaveText(["Prefeitura de Niteroi"]);
    expect(rec.has(/^GET http:\/\/127\.0\.0\.1:\d+\/editais\.json 200$/)).toBe(true);
  });

  test("pending extraction says it is running instead of 'Não extraído'", async ({ page, serve }) => {
    const now = new Date();
    const e = JSON.parse(JSON.stringify(makeEditais(now)[4])) as Record<string, unknown>;
    e["extracaoStatus"] = "pendente";
    await serve({ editais: { editais: [e] } });
    await page.goto("/");
    const c = cards(page).first();
    await expect(c.getByText("Extração em andamento", { exact: true })).toHaveCount(5);
    await expect(c.getByText("Não extraído")).toHaveCount(0);
  });

  test("the block is readable without colour: labels are text and states have words", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    const tags = await page.locator(".tag-nc").allTextContents();
    expect(tags.length).toBeGreaterThan(0);
    for (const t of tags) expect(t).toBe("Não confirmado");
  });
});

test.describe("acessibilidade dos novos estados (axe, WCAG 2.2 AA)", () => {
  test("filters open with every new control and a combined selection", async ({ page, serve }) => {
    await serve();
    await page.goto("/?nivel=superior&uf=DF&cargo=analista");
    await expect(page.locator("#count")).toBeVisible();
    await openFilters(page);
    await scan(page);
    await closeFilters(page);
    await scan(page);
  });

  test("cards with unconfirmed, absent and pending fields", async ({ page, serve }) => {
    await serve();
    await page.goto("/");
    await expect(cards(page)).toHaveCount(6);
    await scan(page);
  });

  test("empty state from the new filters", async ({ page, serve }) => {
    await serve();
    await page.goto("/?cargo=zzzz&nivel=fundamental");
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    await scan(page);
  });

  test("error state is unchanged", async ({ page, serve, rec }) => {
    rec.allow(/\/editais\.json$/, 500);
    await serve({ editaisHandler: (r) => r.fulfill({ status: 500, body: "x" }) });
    await page.goto("/");
    await expect(page.getByRole("alert")).toBeVisible();
    await scan(page);
  });
});

test.describe("meta de dados", () => {
  test("sample banner still shows with the new block", async ({ page, serve }) => {
    const now = new Date();
    await serve({ meta: makeMeta(now, { sample: true, banner: "DADOS DE AMOSTRA: fictícios." }) });
    await page.goto("/");
    await expect(page.getByText("Dados de amostra, não são editais reais")).toBeVisible();
    await expect(cards(page)).toHaveCount(6);
  });
});
