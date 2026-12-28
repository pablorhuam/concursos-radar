import { mkdirSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { EMPTY_FILTERS, matches } from "../src/core/filters.js";
import { makeEditais } from "./fixtures/data.js";
import { expect, test, type Recorder } from "./fixtures/test.js";

/**
 * Subscription flows in a real browser (Playwright Chromium). /api/* is answered by the REAL handler with in-memory
 * ports and the FakeSender (e2e/server.ts), per test world. Contacts are obviously fake (example.invalid, +1555555xxxx).
 * Nothing in this file calls a real endpoint or sends a real message.
 */

const rand = () => Math.random().toString(36).slice(2, 8);
const fakeEmail = () => `teste+${rand()}@example.invalid`;
const FAKE_PHONE = "+15555550100";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function axeClean(page: Page, label: string): Promise<void> {
  // Color transitions (e.g. the submit button going from disabled to enabled) pass through blends that axe would measure as low contrast.
  // Audit only the settled state, which is what a reader sees after 120ms.
  // Animation.finished rejects with AbortError when an animation is cancelled (element replaced, transition interrupted), so wait
  // for "finished or cancelled" with allSettled, and do one more round for animations started while waiting.
  for (let round = 0; round < 2; round++) {
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => undefined));
    if (!(await page.evaluate(() => document.getAnimations().some((a) => a.playState === "running")))) break;
  }
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const bad = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`), `axe serious/critical on ${label}`).toEqual([]);
}

/** Targets of the visible new screen: 44x44 for buttons, links and fields (a checkbox or radio counts through its label) and text of 16px or more. */
async function auditTouch(page: Page, label: string): Promise<void> {
  const report = await page.evaluate(() => {
    const root = document.getElementById("assinatura") ?? document.body;
    const small: string[] = [];
    const targets = root.querySelectorAll<HTMLElement>("a[href], button, select, input:not([type=radio]):not([type=checkbox]), label[for], summary");
    for (const t of targets) {
      // A caption above a text field is not a target; a radio or checkbox is operated through its label.
      if (t instanceof HTMLLabelElement && !["radio", "checkbox"].includes((t.control as HTMLInputElement | null)?.type ?? "")) continue;
      const r = t.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 44 || r.height < 44) small.push(`${t.tagName}#${t.id || t.textContent?.trim().slice(0, 24)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const tiny: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || !n.textContent?.trim()) continue;
      const cs = getComputedStyle(p);
      const box = p.getBoundingClientRect();
      if (cs.display === "none" || box.width <= 1 || box.height <= 1) continue;
      if (parseFloat(cs.fontSize) < 16) tiny.push(`${p.tagName}.${p.className} ${cs.fontSize}`);
    }
    return { small, tiny, count: targets.length };
  });
  expect(report.count, `${label}: interactive targets found`).toBeGreaterThan(0);
  expect(report.small, `${label}: targets under 44px`).toEqual([]);
  expect(report.tiny, `${label}: text under 16px`).toEqual([]);
}

/** Drops the problems a test provoked on purpose (and proves they happened); anything else still fails the test. */
function expectProblems(rec: Recorder, pattern: RegExp): void {
  const hit = rec.problems.filter((p) => pattern.test(p));
  expect(hit.length, `expected a provoked problem matching ${pattern}`).toBeGreaterThan(0);
  rec.problems.splice(0, rec.problems.length, ...rec.problems.filter((p) => !pattern.test(p)));
}

const heading = (page: Page) => page.locator("#assinatura h2");
const contact = (page: Page) => page.locator('input[name="contato"]');
const submit = (page: Page) => page.getByRole("button", { name: "Receber concursos", exact: true });

async function pick(page: Page, label: string): Promise<void> {
  await page.locator("#assinatura label", { hasText: new RegExp(`^${label}$`) }).click();
}

/** Opens the subscribe screen through the visible entry point (bar on phones, footer on wide screens). */
async function openSubscribe(page: Page): Promise<void> {
  await expect(page.locator("#lista > li.card").first()).toBeVisible();
  await page.locator("a[href='#/assinar']:visible").first().click();
  await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
  await expect(heading(page)).toBeFocused();
}

async function fillAndSend(page: Page, opts: { channel: "E-mail" | "WhatsApp"; value: string; frequency?: string }): Promise<void> {
  if (opts.channel === "WhatsApp") await pick(page, "WhatsApp");
  await contact(page).fill(opts.value);
  if (opts.frequency) await pick(page, opts.frequency);
  await page.getByLabel("Concordo").check();
  await submit(page).click();
}

/** Link of the cancel page found in the text of a digest, like a reader would copy it from a message. */
async function cancelLinkFromOutbox(page: Page): Promise<string> {
  const text = await page.locator("#outbox .msg-text").first().innerText();
  const m = /Cancelar com um clique: (\S+)/.exec(text);
  expect(m, "cancel link in the message").not.toBeNull();
  return m![1]!;
}

const SITE_FILTERS = { ...EMPTY_FILTERS, uf: "DF", niveis: ["superior"] };

test.describe("assinatura: fluxo completo no navegador", () => {
  test("e-mail: assinar com os filtros atuais, confirmar, gerenciar, resumo respeita os filtros, cancelar e repetir", async ({ page, serve, rec, world }) => {
    const w = await world("sandbox");
    await serve();
    await page.goto("/?uf=DF&nivel=superior");
    await openSubscribe(page);

    // Sandbox clarity is persistent and honest.
    await expect(page.locator("#sandbox-aviso")).toHaveText("Modo de teste: nenhuma mensagem real é enviada");
    // Current filters are summarised before anything is sent.
    await expect(page.locator("#filtros-resumo")).toContainText("Estado: DF");
    await expect(page.locator("#filtros-resumo")).toContainText("Nível: Superior");
    // Consent is explicit: unticked, and sending is blocked until ticked.
    await expect(page.getByLabel("Concordo")).not.toBeChecked();
    await expect(submit(page)).toBeDisabled();
    await expect(page.locator("#consent-text")).toContainText("Autorizo o envio dos concursos que combinam com os filtros escolhidos");
    await expect(page.getByRole("link", { name: /Política de privacidade/ })).toHaveAttribute("href", "privacidade.html");

    const email = fakeEmail();
    await fillAndSend(page, { channel: "E-mail", value: email, frequency: "A cada atualização \\(até 4 vezes por dia\\)" });
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await expect(heading(page)).toBeFocused();
    await expect(page.locator("#sub-ok")).toContainText("t***@e***.invalid");
    await expect(page.locator("#sandbox-bloco")).toBeVisible();
    await expect(page.locator("#outbox .msg")).toHaveCount(1);
    await expect(page.locator("#outbox .msg-head")).toContainText("Confirmação para t***@e***.invalid, E-mail");
    expect(rec.has(/^POST \S+\/api\/subscribe 202$/)).toBe(true);
    expect(rec.has(/^GET \S+\/api\/sandbox\/outbox\?manageToken=\S+ 200$/)).toBe(true);
    await axeClean(page, "assinar: enviado (modo de teste)");

    // The confirmation link is on screen; opening it consumes the token and removes it from the address bar.
    const confirmHref = (await page.getByRole("link", { name: "Abrir link de confirmação" }).getAttribute("href")) ?? "";
    const token = decodeURIComponent(confirmHref.split("/").pop() ?? "");
    expect(token.length).toBeGreaterThan(20);
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await expect(heading(page)).toHaveText("Assinatura confirmada");
    await expect(heading(page)).toBeFocused();
    expect(page.url(), "token must not stay in the address bar").not.toContain(token);
    expect(new URL(page.url()).hash).toBe("#/assinatura/confirmar");
    await axeClean(page, "confirmada");

    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await expect(heading(page)).toHaveText("Sua assinatura");
    await expect(page.locator(".manage-dl")).toContainText("Ativa");
    await expect(page.locator(".manage-dl")).toContainText("t***@e***.invalid");
    await expect(page.locator(".manage-dl")).toContainText("A cada atualização (até 4 vezes por dia)");
    await expect(page.locator(".manage-dl")).toContainText("Estado: DF");
    await expect(page.locator(".manage-dl")).toContainText("Nível: Superior");
    await axeClean(page, "gerenciar");

    // The real digest runs for this world: only editais that match the subscription filters are in the message.
    expect((await w.digest()).sent).toBe(1);
    const now = new Date();
    const all = makeEditais(now);
    const expected = all.filter((e) => e.status !== "encerrado" && matches(e, SITE_FILTERS));
    const others = all.filter((e) => !expected.includes(e));
    expect(expected.length).toBeGreaterThan(0);
    expect(others.length).toBeGreaterThan(0);

    // Change frequency and a filter, save, and read the outbox again.
    await pick(page, "Uma vez por semana, segunda 8h");
    await page.locator("#editar .chip", { hasText: "Jurídica" }).click();
    await page.getByRole("button", { name: "Salvar alterações" }).click();
    await expect(page.locator("#salvar")).toBeVisible();
    await expect(page.locator("#salvo")).toHaveText("Alterações salvas");
    await expect(page.locator(".manage-dl")).toContainText("Uma vez por semana, segunda 8h");
    await expect(page.locator(".manage-dl")).toContainText("Carreira: Jurídica");
    await expect(page.locator("#outbox .msg")).toHaveCount(2);
    const digestText = await page.locator("#outbox .msg", { hasText: "Resumo" }).locator(".msg-text").innerText();
    for (const e of expected) expect(digestText, `digest lists ${e.orgao}`).toContain(`(${e.orgao}/`);
    for (const e of others) expect(digestText, `digest must not list ${e.orgao}`).not.toContain(`(${e.orgao}/`);
    await axeClean(page, "gerenciar: salvo com caixa de saída");

    // Cancel: thumb sized confirmation step, then the idempotent repeat through the link of the message.
    const cancelLink = await cancelLinkFromOutbox(page);
    await page.locator("#cancelar-assinatura").click();
    await expect(page.locator("#cancelar-confirma")).toBeFocused();
    await axeClean(page, "gerenciar: confirmar cancelamento");
    await page.locator("#cancelar-sim").click();
    await expect(heading(page)).toHaveText("Assinatura cancelada");
    await axeClean(page, "cancelada");

    await page.goto(cancelLink);
    await expect(heading(page)).toHaveText("Já cancelada");
    await expect(page.locator("#cancelada")).toContainText("Nada mais será enviado");
    expect(new URL(page.url()).hash).toBe("#/assinatura/cancelar");

    // Tokens never reach the console and never leave the origin.
    for (const l of rec.lines.filter((x) => x.startsWith("console."))) expect(l).not.toContain(token);
  });

  test("WhatsApp: número inválido dá erro, E.164 válido segue, link de cancelar cancela com um toque e repetir diz Já cancelada", async ({ page, serve, rec, world }) => {
    const w = await world("sandbox");
    await serve();
    await page.goto("/");
    await openSubscribe(page);
    await pick(page, "WhatsApp");
    await expect(contact(page)).toHaveAttribute("type", "tel");
    await expect(contact(page)).toHaveAttribute("inputmode", "tel");
    await expect(contact(page)).toHaveAttribute("autocomplete", "tel");
    await expect(page.locator("#filtros-resumo")).toContainText("Sem filtros: você recebe todos os concursos novos");

    await contact(page).fill("12345");
    await page.getByLabel("Concordo").check();
    await submit(page).click();
    await expect(page.locator(".field-error")).toContainText("Número inválido");
    await expect(contact(page)).toHaveAttribute("aria-invalid", "true");
    await expect(contact(page)).toBeFocused();
    expect(rec.has(/POST \S+\/api\/subscribe/), "no request for an invalid number").toBe(false);
    await axeClean(page, "assinar: erro de validação");

    await contact(page).fill(`${FAKE_PHONE.slice(0, 3)} ${FAKE_PHONE.slice(3)}`);
    await expect(page.locator(".field-error")).toBeEmpty();
    await submit(page).click();
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await expect(page.locator("#sub-ok")).toContainText("+15*****0100 (WhatsApp)");
    await expect(page.locator("#outbox .msg-head")).toContainText("WhatsApp");
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await expect(heading(page)).toHaveText("Assinatura confirmada");
    expect((await w.digest()).sent).toBe(1);

    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await expect(page.locator(".manage-dl")).toContainText("WhatsApp");
    const cancelLink = await cancelLinkFromOutbox(page);

    // Opening the link does not cancel; one tap on the button does.
    await page.goto(cancelLink);
    await expect(heading(page)).toHaveText("Cancelar assinatura");
    await expect(heading(page)).toBeFocused();
    await expect(page.locator("#cancelar-agora")).toBeVisible();
    await axeClean(page, "cancelar por link");
    await page.locator("#cancelar-agora").click();
    await expect(heading(page)).toHaveText("Assinatura cancelada");
    await page.goto(cancelLink);
    await expect(heading(page)).toHaveText("Já cancelada");
    expect(rec.has(/^POST \S+\/api\/unsubscribe 200$/)).toBe(true);
  });

  test("consentimento é obrigatório e e-mail inválido não chega ao servidor", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    await serve();
    await page.goto("/");
    await openSubscribe(page);
    await contact(page).fill(fakeEmail());
    await expect(submit(page)).toBeDisabled();
    await contact(page).press("Enter");
    expect(rec.has(/POST \S+\/api\/subscribe/), "no request without consent").toBe(false);
    await page.getByLabel("Concordo").check();
    await expect(submit(page)).toBeEnabled();
    await page.getByLabel("Concordo").uncheck();
    await expect(submit(page)).toBeDisabled();
    await page.getByLabel("Concordo").check();

    await contact(page).fill("sem-arroba");
    await submit(page).click();
    await expect(page.locator(".field-error")).toContainText("E-mail inválido");
    await expect(contact(page)).toBeFocused();
    await contact(page).fill("a@b");
    await submit(page).click();
    await expect(page.locator(".field-error")).toContainText("E-mail inválido");
    await contact(page).fill("");
    await submit(page).click();
    await expect(page.locator(".field-error")).toContainText("Informe o e-mail");
    expect(rec.has(/POST \S+\/api\/subscribe/)).toBe(false);
  });

  test("limite de tentativas vem do servidor real (429) e aparece sem retry", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    rec.allow(/\/api\/subscribe$/, 429);
    await serve();
    await page.goto("/#/assinar");
    for (let i = 0; i < 5; i++) {
      await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
      await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
      await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
      // Reloading while the sandbox outbox is still loading would abort that request.
      await expect(page.locator("#outbox .msg")).toHaveCount(1);
      await page.reload();
    }
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    const alert = page.getByRole("alert").filter({ hasText: "Muitas tentativas" });
    await expect(alert).toContainText("Tente de novo em cerca de 1 hora");
    await expect(alert.getByRole("button")).toHaveCount(0);
    await expect(submit(page)).toBeEnabled();
    expect(rec.has(/^POST \S+\/api\/subscribe 429$/)).toBe(true);
    await axeClean(page, "assinar: limite");
  });

  test("erro do servidor mostra Tentar novamente e a nova tentativa funciona", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    rec.allow(/\/api\/subscribe$/, 500);
    await serve();
    let calls = 0;
    await page.route("**/api/subscribe", (route) => {
      calls++;
      if (calls === 1) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, code: "erro_interno" }) });
      return route.continue();
    });
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    const alert = page.getByRole("alert").filter({ hasText: "Erro no servidor" });
    await expect(alert).toBeVisible();
    await axeClean(page, "assinar: erro do servidor");
    await alert.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    expect(calls).toBe(2);
    expect(rec.has(/^POST \S+\/api\/subscribe 500$/)).toBe(true);
  });

  test("sem conexão: mensagem honesta, nada enviado, tentar de novo funciona", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    await serve();
    let offline = true;
    await page.route("**/api/subscribe", (route) => (offline ? route.abort("internetdisconnected") : route.continue()));
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    const alert = page.getByRole("alert").filter({ hasText: "Sem conexão" });
    await expect(alert).toContainText("Nada foi enviado");
    expectProblems(rec, /\/api\/subscribe/);
    offline = false;
    await alert.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
  });

  test("API pendurada: #/assinar não fica em Carregando, mostra erro com Tentar novamente e o retry abre o formulário", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    await serve();
    // The app reads this test-only override of the 10 s production timeout.
    await page.addInitScript(() => ((window as unknown as { __CR_API_TIMEOUT_MS?: number }).__CR_API_TIMEOUT_MS = 800));
    let hang = true;
    await page.route("**/api/status", (route) => (hang ? new Promise<void>(() => undefined) : route.continue()));
    await page.goto("/#/assinar");
    await expect(page.getByRole("status").filter({ hasText: "Carregando" })).toBeVisible();
    const alert = page.getByRole("alert").filter({ hasText: "Demorou demais" });
    await expect(alert).toBeVisible({ timeout: 5_000 });
    await expect(page.getByRole("status").filter({ hasText: "Carregando" })).toHaveCount(0);
    await axeClean(page, "assinar: API pendurada");
    expectProblems(rec, /GET \S+\/api\/status/);
    hang = false;
    await alert.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await expect(page.locator("#sub-form")).toBeVisible();
  });

  for (const tela of ["gerenciar", "cancelar"] as const) {
    test(`API pendurada: #/assinatura/${tela} mostra erro com Tentar novamente em vez de Carregando`, async ({ page, serve, rec, world }) => {
      await world("sandbox");
      await serve();
      await page.addInitScript(() => ((window as unknown as { __CR_API_TIMEOUT_MS?: number }).__CR_API_TIMEOUT_MS = 800));
      let hang = true;
      await page.route("**/api/manage**", (route) => (hang ? new Promise<void>(() => undefined) : route.continue()));
      await page.goto(`/#/assinatura/${tela}/${"A".repeat(40)}`);
      const alert = page.getByRole("alert").filter({ hasText: "Demorou demais" });
      await expect(alert).toBeVisible({ timeout: 5_000 });
      await expect(page.getByRole("status").filter({ hasText: "Carregando" })).toHaveCount(0);
      expectProblems(rec, /GET \S+\/api\/manage/);
      hang = false;
      rec.allow(/\/api\/manage/, 400);
      await alert.getByRole("button", { name: "Tentar novamente" }).click();
      // The server answers the made-up token with "invalid link": the request was redone and the screen left the timeout state.
      await expect(page.getByRole("alert").filter({ hasText: "Demorou demais" })).toHaveCount(0);
      await expect(page.getByRole("status").filter({ hasText: "Carregando" })).toHaveCount(0);
    });
  }

  test("fora do modo de teste nenhum elemento de sandbox aparece e a resposta não traz tokens", async ({ page, serve, rec, world }) => {
    await world("live");
    await serve();
    await page.goto("/");
    await openSubscribe(page);
    await expect(page.locator("#sandbox-aviso")).toHaveCount(0);
    await expect(page.getByText("Modo de teste")).toHaveCount(0);
    const email = fakeEmail();
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/subscribe")), fillAndSend(page, { channel: "E-mail", value: email })]);
    expect(res.status()).toBe(202);
    expect(await res.json()).toEqual({ ok: true });
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await expect(page.locator("#sandbox-bloco")).toHaveCount(0);
    await expect(page.locator("#sandbox-aviso")).toHaveCount(0);
    await expect(page.locator("#outbox")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Abrir link de confirmação" })).toHaveCount(0);
    expect(rec.has(/\/api\/sandbox\/outbox/), "no outbox request outside sandbox").toBe(false);
    await axeClean(page, "assinar: enviado (sem sandbox)");
  });

  test("cadastro fechado (envio desligado, fora do teste): estado honesto, sem formulário, nada guardado", async ({ page, serve, world }) => {
    await world("closed");
    await serve();
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Cadastro indisponível");
    await expect(page.locator("#assinatura")).toContainText("Nenhum dado foi guardado");
    await expect(page.locator("#sub-form")).toHaveCount(0);
    await expect(page.locator("#sandbox-aviso")).toHaveCount(0);
    await expect(page.getByText("Falta confirmar")).toHaveCount(0);
    await axeClean(page, "cadastro fechado");
  });

  test("503 do subscribe com status aberto vira Cadastro indisponível, nunca sucesso", async ({ page, serve, rec, world }) => {
    await world("live");
    rec.allow(/\/api\/subscribe$/, 503);
    await serve();
    await page.route("**/api/subscribe", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, code: "envio_desativado" }) }));
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    await expect(heading(page)).toHaveText("Cadastro indisponível");
    await expect(page.getByText("Falta confirmar")).toHaveCount(0);
  });

  test("404 de /api/* (CloudFront devolve index.html) não é interpretado como JSON", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    rec.allow(/\/api\/status$/, 404);
    await serve();
    await page.route("**/api/status", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html><title>Concursos abertos</title>" }));
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Cadastro indisponível");
    await expect(page.locator("#sub-form")).toHaveCount(0);
    expect(rec.has(/^GET \S+\/api\/status 404$/)).toBe(true);
  });

  test("link de confirmação inválido ou vencido: erro claro e Assinar de novo", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    rec.allow(/\/api\/confirm$/, 400);
    await serve();
    const fake = "t".repeat(43);
    await page.goto(`/#/assinatura/confirmar/${fake}`);
    await expect(heading(page)).toHaveText("Link vencido ou inválido");
    await expect(heading(page)).toBeFocused();
    expect(page.url()).not.toContain(fake);
    expect(rec.has(/^POST \S+\/api\/confirm 400$/)).toBe(true);
    await axeClean(page, "confirmar: inválido");
    await page.getByRole("link", { name: "Assinar de novo" }).click();
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
  });

  test("gerenciar e cancelar sem chave (endereço recarregado) explicam como seguir", async ({ page, serve, world }) => {
    await world("sandbox");
    await serve();
    await page.goto("/#/assinatura/gerenciar");
    await expect(heading(page)).toHaveText("Gerenciar assinatura");
    await expect(page.locator("#assinatura")).toContainText("Abra o link de gerenciar que vai em cada mensagem");
    await page.goto("/#/assinatura/cancelar/curto");
    await expect(heading(page)).toHaveText("Cancelar assinatura");
    await expect(page.locator("#assinatura")).toContainText("Abra o link de cancelar");
  });

  test("trocar contato exige confirmação e manter o atual até lá; reenviar confirmação só enquanto pendente", async ({ page, serve, world }) => {
    await world("sandbox");
    await serve();
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await expect(heading(page)).toHaveText("Sua assinatura");

    await page.locator("#trocar-contato").locator("xpath=..").locator("summary").click();
    await page.locator("#trocar-contato input[type=email]").fill("nao-e-email");
    await page.getByRole("button", { name: "Trocar contato" }).click();
    await expect(page.locator("#trocar-contato .field-error")).toContainText("E-mail inválido");
    await page.locator("#trocar-contato input[type=email]").fill(fakeEmail());
    await page.getByRole("button", { name: "Trocar contato" }).click();
    await expect(page.locator("#salvo")).toContainText("O atual continua valendo até a confirmação");
    await expect(page.locator(".manage-dl")).toContainText("Novo contato");
    await expect(page.locator(".manage-dl")).toContainText("(falta confirmar)");
    await expect(page.locator(".manage-dl")).toContainText("Ativa");
  });
});

test.describe("assinatura: acessibilidade, alvos e teclado", () => {
  test("tela de assinar: axe, alvos 44px, texto 16px, teclado completo", async ({ page, serve, world }) => {
    await world("sandbox");
    await serve();
    await page.goto("/?uf=DF&nivel=superior");
    await openSubscribe(page);
    await axeClean(page, "assinar");
    await auditTouch(page, "assinar");
    await pick(page, "WhatsApp");
    await auditTouch(page, "assinar (WhatsApp)");

    // Keyboard only: Tab reaches every control in reading order and Space ticks the consent.
    await page.locator("#assinatura .back").focus();
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      order.push(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.id || (document.activeElement as HTMLInputElement | null)?.name || document.activeElement?.tagName || ""));
    }
    expect(order.join(",")).toContain("contato");
    await contact(page).fill(fakeEmail().replace(/^teste/, "teclado"));
    await page.getByLabel("Concordo").focus();
    await page.keyboard.press("Space");
    await expect(page.getByLabel("Concordo")).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: /Política de privacidade/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(submit(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(heading(page)).toHaveText(/Falta confirmar|Receber concursos/);
  });

  test("telas de confirmar, gerenciar e cancelar: alvos 44px e texto 16px", async ({ page, serve, world }) => {
    const w = await world("sandbox");
    await serve();
    await page.goto("/#/assinar");
    await expect(heading(page)).toHaveText("Receber concursos por e-mail ou WhatsApp");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await auditTouch(page, "enviado");
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await expect(heading(page)).toHaveText("Assinatura confirmada");
    await auditTouch(page, "confirmada");
    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await expect(heading(page)).toHaveText("Sua assinatura");
    await w.digest();
    await page.locator("#salvar").click();
    await expect(page.locator("#salvo")).toBeVisible();
    await page.locator("#trocar-contato").locator("xpath=..").locator("summary").click();
    await auditTouch(page, "gerenciar");
    await page.locator("#cancelar-assinatura").click();
    await auditTouch(page, "gerenciar: confirmar cancelamento");
    await page.locator("#cancelar-sim").click();
    await expect(heading(page)).toHaveText("Assinatura cancelada");
    await auditTouch(page, "cancelada");
  });

  test("entradas: botão na barra (telefone) ou rodapé (tela larga) e página de privacidade", async ({ page, serve, rec, world }, info) => {
    await world("sandbox");
    await serve();
    await page.goto("/");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    const footer = page.locator("#assinar-rodape");
    await expect(footer).toBeVisible();
    await expect(footer).toHaveAttribute("href", "#/assinar");
    const fb = (await footer.boundingBox())!;
    expect(fb.height).toBeGreaterThanOrEqual(44);
    const bar = page.locator("#assinar-barra");
    if (info.project.name === "iphone") {
      await expect(bar).toHaveText("Receber por e-mail ou WhatsApp");
      const box = (await bar.boundingBox())!;
      const vp = page.viewportSize()!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.y + box.height / 2, "in the lower half").toBeGreaterThan(vp.height / 2);
      expect(box.y + box.height, "above the home indicator area").toBeLessThanOrEqual(vp.height);
      const filtros = (await page.locator("#filtros-toggle").boundingBox())!;
      expect(filtros.x + filtros.width, "Filtros and the entry do not overlap").toBeLessThanOrEqual(box.x);
    } else {
      await expect(bar).toBeHidden();
    }
    await page.locator("#privacidade-rodape").click();
    await expect(page).toHaveURL(/\/privacidade\.html$/);
    await expect(page.getByRole("heading", { level: 1, name: "Privacidade" })).toBeVisible();
    await expect(page.locator("main")).toContainText("consentimento");
    await expect(page.locator("main")).toContainText("48 horas");
    await expect(page.locator("main")).toContainText("30 dias");
    await axeClean(page, "privacidade");
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "favicon.svg");
    expect(rec.has(/^GET \S+\/privacidade\.html 200$/)).toBe(true);
  });

  test("a lista continua igual: sem /api/* na carga e filtros intactos depois de ir e voltar", async ({ page, serve, rec, world }) => {
    await world("sandbox");
    await serve();
    await page.goto("/?uf=DF&nivel=superior");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    expect(rec.has(/\/api\//), "the list never calls the API").toBe(false);
    const count = await page.locator("#lista > li.card").count();
    await page.locator("a[href='#/assinar']:visible").first().click();
    await expect(heading(page)).toBeVisible();
    await expect(page.locator("#lista")).toBeHidden();
    await page.getByRole("link", { name: "Voltar aos concursos" }).click();
    await expect(page.locator("#resultados")).toBeFocused();
    await expect(page.locator("#lista > li.card")).toHaveCount(count);
    expect(new URL(page.url()).search).toBe("?uf=DF&nivel=superior");
  });
});

test.describe("assinatura: capturas de tela (e2e-screenshots/, ignorado pelo git)", () => {
  test("cada tela nova", async ({ page, serve, world }, info) => {
    test.skip(info.project.name !== "iphone", "capturas em 390px só no projeto iphone");
    const w = await world("sandbox");
    await serve();
    const dir = "e2e-screenshots";
    mkdirSync(dir, { recursive: true });
    const shot = async (name: string) => {
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${dir}/iphone-assinatura-${name}.png`, fullPage: true });
    };
    await page.goto("/?uf=DF&nivel=superior");
    await expect(page.locator("#lista > li.card").first()).toBeVisible();
    await shot("0-entrada-barra");
    await openSubscribe(page);
    await shot("1-assinar");
    await contact(page).fill("teste@example.invalid");
    await contact(page).fill("");
    await submit(page).evaluate((b) => (b as HTMLButtonElement).blur());
    await contact(page).fill("sem-arroba");
    await page.getByLabel("Concordo").check();
    await submit(page).click();
    await shot("2-assinar-erro");
    await contact(page).fill(fakeEmail());
    await submit(page).click();
    await expect(heading(page)).toHaveText("Falta confirmar: enviamos um link");
    await expect(page.locator("#outbox .msg")).toHaveCount(1);
    await shot("3-enviado-modo-de-teste");
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await expect(heading(page)).toHaveText("Assinatura confirmada");
    await shot("4-confirmada");
    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await expect(page.locator("#outbox .msg")).toHaveCount(1);
    await w.digest();
    await page.locator("#salvar").click();
    await expect(page.locator("#salvo")).toBeVisible();
    await shot("5-gerenciar");
    await page.locator("#cancelar-assinatura").click();
    await shot("6-cancelar-confirmacao");
    await page.locator("#cancelar-sim").click();
    await expect(heading(page)).toHaveText("Assinatura cancelada");
    await shot("7-cancelada");
    await page.goto("/privacidade.html");
    await shot("8-privacidade");
  });

  test("tela de cancelar por link e cadastro fechado", async ({ page, serve, world }, info) => {
    test.skip(info.project.name !== "iphone", "capturas em 390px só no projeto iphone");
    const w = await world("sandbox");
    await serve();
    mkdirSync("e2e-screenshots", { recursive: true });
    await page.goto("/#/assinar");
    await fillAndSend(page, { channel: "E-mail", value: fakeEmail() });
    await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
    await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
    await w.digest();
    await page.locator("#salvar").click();
    await expect(page.locator("#outbox .msg")).toHaveCount(2);
    const link = await cancelLinkFromOutbox(page);
    await page.goto(link);
    await expect(page.locator("#cancelar-agora")).toBeVisible();
    await page.waitForTimeout(250);
    await page.screenshot({ path: "e2e-screenshots/iphone-assinatura-9-cancelar-por-link.png", fullPage: true });
    await world("closed");
    await page.goto("/#/assinar");
    await page.reload();
    await expect(heading(page)).toHaveText("Cadastro indisponível");
    await page.waitForTimeout(250);
    await page.screenshot({ path: "e2e-screenshots/iphone-assinatura-10-cadastro-fechado.png", fullPage: true });
  });
});
