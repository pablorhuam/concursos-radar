import { mkdirSync } from "node:fs";
import { makeMeta } from "./fixtures/data.js";
import { chip, closeFilters, expect, openFilters, test } from "./fixtures/test.js";

test.describe("capturas de tela (e2e-screenshots/, ignorado pelo git)", () => {
  test("main states", async ({ page, serve }, info) => {
    const dir = "e2e-screenshots";
    mkdirSync(dir, { recursive: true });
    const p = info.project.name;
    const shot = async (name: string) => { await page.waitForTimeout(250); return page.screenshot({ path: `${dir}/${p}-${name}.png`, fullPage: false }); };
    const now = new Date();
    await serve({ meta: makeMeta(now, { sample: true, banner: "DADOS DE AMOSTRA: os itens abaixo são fictícios e não representam editais reais.", lastSuccessAt: new Date(now.getTime() - 14 * 3_600_000).toISOString() }) });
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await shot("1-lista-amostra-desatualizado");
    await openFilters(page);
    await chip(page, "Jurídica").click();
    await chip(page, "Tecnologia da informação").click();
    await shot("2-filtros");
    await closeFilters(page);
    await page.locator("#resultados").scrollIntoViewIfNeeded();
    await shot("3-resultado-filtrado");
    await page.goto("/?carreira=saude&uf=DF");
    await expect(page.getByRole("heading", { name: "Nenhum concurso com esses filtros" })).toBeVisible();
    await shot("4-vazio");
    // Novos filtros e campos do edital.
    await page.goto("/?nivel=superior&uf=DF&cargo=tecnologia");
    await expect(page.locator("#lista > li.card")).toHaveCount(1);
    await openFilters(page);
    await page.locator("#orgao").scrollIntoViewIfNeeded();
    await shot("5-filtros-novos");
    await closeFilters(page);
    await page.locator("#lista > li.card").first().scrollIntoViewIfNeeded();
    await shot("6-card-campos-completos");
    await page.goto("/?uf=SP&nivel=superior");
    await page.locator("#lista > li.card").first().locator(".campos-box").scrollIntoViewIfNeeded();
    await shot("7-card-nao-confirmado");
    await page.goto("/?orgao=Policia%20Civil%20de%20Minas%20Gerais");
    await page.locator("#lista > li.card").first().locator(".campos-box").scrollIntoViewIfNeeded();
    await shot("8-card-nao-extraido");
  });
});
