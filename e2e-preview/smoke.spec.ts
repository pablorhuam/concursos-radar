import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Recorder } from "../e2e/fixtures/test.js";
import { isAllowedUrl } from "../src/core/allowlist.js";
import { editalSchema, metaSchema } from "../src/core/schema.js";

const base = process.env["PREVIEW_URL"] ?? "";
/**
 * What the bucket must be serving. "auto" (default) follows meta.json: sample data must be labelled as sample, real data
 * must be real and fresh. "sample" and "real" pin the expectation, so a manual run can fail on the wrong state.
 */
const expectData = process.env["EXPECT_DATA"] ?? "auto";
/** The headless collection runs every 6 h; a report older than this means collection stopped. */
const MAX_HEADLESS_AGE_MS = 13 * 60 * 60 * 1000;
/** Short sha of the build that must be live. CI sets it from the deployed commit; locally it is HEAD. */
const expectedBuild = process.env["EXPECTED_BUILD"] ?? execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();

// Outside CI an unset URL skips; in CI (or with a wrong URL) the test fails instead of passing silently.
test.skip(base === "" && !process.env["CI"], "PREVIEW_URL is not set");

/** Real browsers do not fetch the favicon on every page load, so it is asserted from the markup and requested explicitly. */
const ICONS = [
  { rel: "icon", path: "/favicon.svg", type: /^image\/svg\+xml/ },
  { rel: "apple-touch-icon", path: "/apple-touch-icon.png", type: /^image\/png/ },
] as const;

test("preview serves the page, the data files and security headers without console or network errors", async ({ page, request }, info) => {
  expect(base, "PREVIEW_URL must be the CloudFront URL").toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  const rec = new Recorder(page, new URL(base).origin);
  await page.goto("/");
  await expect(page.locator("#updated")).toHaveText(/^Atualizado em \d{2}\/\d{2} \d{2}:\d{2} \(horário de Brasília\)$/);
  await expect(page.locator("#resultados")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await info.attach("network-console.log", { body: rec.lines.join("\n"), contentType: "text/plain" });
  console.log(rec.lines.join("\n"));
  expect(rec.problems, rec.problems.join("\n")).toEqual([]);
  expect(rec.has(/^GET \S+\/editais\.json 200$/)).toBe(true);
  expect(rec.has(/^GET \S+\/meta\.json 200$/)).toBe(true);

  // Icons: declared in index.html, then requested explicitly (METHOD URL STATUS recorded).
  const explicit: string[] = [];
  for (const icon of ICONS) {
    const href = await page.locator(`link[rel="${icon.rel}"]`).first().getAttribute("href");
    expect(href, `index.html must declare link rel=${icon.rel}`).not.toBeNull();
    const url = new URL(href ?? "", page.url());
    expect(url.pathname, `link rel=${icon.rel} href`).toBe(icon.path);
    const res = await request.get(url.toString());
    explicit.push(`GET ${url.toString()} ${res.status()} ${res.headers()["content-type"] ?? ""}`);
    expect(res.status(), `GET ${url.toString()} status`).toBe(200);
    expect(res.headers()["content-type"] ?? "", `GET ${url.toString()} content-type`).toMatch(icon.type);
  }
  await info.attach("icon-requests.log", { body: explicit.join("\n"), contentType: "text/plain" });
  console.log(explicit.join("\n"));

  const index = await request.get("/");
  expect(index.status(), "GET / status").toBe(200);
  expect(index.headers()["content-security-policy"] ?? "").toContain("default-src 'self'");
  expect(index.headers()["strict-transport-security"] ?? "").toContain("max-age=");
  expect(index.headers()["x-content-type-options"]).toBe("nosniff");

  const meta = await request.get("/meta.json");
  expect(meta.status(), "GET /meta.json status").toBe(200);
  const metaJson: unknown = await meta.json();
  const body = metaJson as { sample: boolean };
  expect(["auto", "sample", "real"], "EXPECT_DATA must be auto, sample or real").toContain(expectData);
  if (expectData !== "auto") expect(body.sample, `meta.sample with EXPECT_DATA=${expectData}`).toBe(expectData === "sample");
  const editais = await request.get("/editais.json");
  expect(editais.status(), "GET /editais.json status").toBe(200);
  const served = ((await editais.json()) as { editais: unknown[] }).editais;
  expect(served.length, "editais.json must list at least one edital").toBeGreaterThan(0);
  const banner = page.getByRole("heading", { name: "Dados de amostra, não são editais reais" });
  const parsed = served.map((e) => editalSchema.safeParse(e));
  expect(parsed.flatMap((r, i) => (r.success ? [] : [`item ${i}: ${r.error.message.slice(0, 200)}`])), "editais.json items against src/core/schema.ts").toEqual([]);
  const items = parsed.flatMap((r) => (r.success ? [r.data] : []));
  if (body.sample) {
    await expect(banner).toBeVisible();
  } else {
    await expect(banner, "real data must not show the sample banner").toHaveCount(0);
    expect(items.filter((e) => /^AMOSTRA:/i.test(e.titulo)).map((e) => e.titulo), "real data must not carry sample titles").toEqual([]);
    expect(items.filter((e) => !isAllowedUrl(e.urlOriginal)).map((e) => e.urlOriginal), "urlOriginal outside the host allowlist (src/core/allowlist.ts)").toEqual([]);
    const m = metaSchema.parse(metaJson);
    const headless = m.sources["headless"] as { status: string; reportedAt?: string } | undefined;
    expect(["ok", "parcial"], `meta.sources.headless.status (${JSON.stringify(headless)})`).toContain(headless?.status);
    const age = Date.now() - Date.parse(headless?.reportedAt ?? "");
    expect(age, `meta.sources.headless.reportedAt ${headless?.reportedAt} must be within 13 h`).toBeLessThan(MAX_HEADLESS_AGE_MS);
    expect(m.counts.total, "meta.counts.total matches editais.json").toBe(served.length);
  }
});

// Owner-reported (twice): the browser kept running an old app.js after a deploy. The smoke used to open a brand new
// browser each time and never looked at which build or which cache headers the URL served, so it could not see it.
test("preview serves THIS build, with headers that stop a browser from reusing an old app.js", async ({ request, browser }) => {
  expect(base).toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  expect(expectedBuild, "EXPECTED_BUILD must be the short sha of the deployed commit").toMatch(/^[0-9a-f]{7,40}$/);

  const index = await request.get("/", { headers: { "cache-control": "no-cache" } });
  expect(index.status(), "GET / status").toBe(200);
  expect(index.headers()["cache-control"], `GET ${base} cache-control`).toBe("no-cache");
  expect(index.headers()["etag"], `GET ${base} etag`).toBeTruthy();
  const html = await index.text();
  expect(html.match(/<meta name="build" content="([^"]+)">/)?.[1], "build id in the served HTML").toBe(expectedBuild);

  const jsName = html.match(/<script type="module" src="([^"]+)">/)?.[1] ?? "";
  const cssName = html.match(/<link rel="stylesheet" href="([^"]+)">/)?.[1] ?? "";
  expect(jsName, "the HTML must reference a content-hashed JS").toMatch(/^app\.[0-9a-f]{10}\.js$/);
  expect(cssName, "the HTML must reference a content-hashed CSS").toMatch(/^styles\.[0-9a-f]{10}\.css$/);
  for (const name of [jsName, cssName]) {
    const res = await request.get(`/${name}`);
    expect(res.status(), `GET /${name} status`).toBe(200);
    expect(res.headers()["cache-control"], `GET /${name} cache-control`).toBe("public, max-age=31536000, immutable");
    if (name === jsName) expect(await res.text(), `GET /${name} must carry this build id`).toContain(expectedBuild);
  }
  const data = await request.get("/editais.json");
  expect(data.headers()["cache-control"], "GET /editais.json cache-control").toMatch(/max-age=(\d{1,3})\b/);
  for (const shim of ["/app.js", "/styles.css", "/privacidade.html"]) {
    const res = await request.get(shim);
    expect(res.headers()["cache-control"], `GET ${shim} cache-control`).toBe("no-cache");
  }

  // Fresh context, then a second visit in the same context (what a returning visitor does, with the browser cache on).
  const ctx = await browser.newContext({ locale: "pt-BR" });
  try {
    const page = await ctx.newPage();
    for (const visit of ["first visit", "second visit (browser cache warm)"]) {
      await page.goto("/");
      await expect(page.locator("#lista > li.card").first(), visit).toBeVisible();
      expect(await page.locator("html").getAttribute("data-build"), `${visit}: build id the browser runs`).toBe(expectedBuild);
      expect(await page.locator('meta[name="build"]').getAttribute("content"), `${visit}: build id in the page`).toBe(expectedBuild);
      await page.waitForLoadState("networkidle");
    }
  } finally {
    await ctx.close();
  }
});

// Screenshots of the deployed preview (folder is gitignored): desktop and iPhone viewport projects.
test("preview screenshot", async ({ page }, info) => {
  expect(base).toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  mkdirSync("preview-screenshots", { recursive: true });
  await page.goto("/");
  await expect(page.locator("#resultados")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `preview-screenshots/${info.project.name}.png`, fullPage: false });
});

// ---------- filters, edital fields and the subscription flow against the public URL ----------
// Written in FEAT-005, first run in FEAT-007. The preview is SANDBOX with the FakeSender: nothing is delivered.
// Contacts are reserved/fake (example.invalid, +1555555xxxx). The flow refuses to run unless /api/status says sandbox:true.

const rnd = () => Math.random().toString(36).slice(2, 8);

test("preview: filters combined with the URL and the five edital fields (with the honest 'Não extraído')", async ({ page }) => {
  expect(base).toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  const rec = new Recorder(page, new URL(base).origin);
  await page.goto("/");
  await expect(page.locator("#lista > li.card").first()).toBeVisible();
  const all = await page.locator("#lista > li.card").count();
  await page.waitForLoadState("networkidle"); // a navigation mid-load would abort requests and look like a network error
  await page.goto("/?nivel=superior&uf=DF");
  await expect(page.locator("#count")).toContainText(/concurso/);
  const some = await page.locator("#lista > li.card").count();
  expect(some, "filters narrow or keep the list").toBeLessThanOrEqual(all);
  // The app writes its own canonical parameter order; compare the parameters, not their order.
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ nivel: "superior", uf: "DF" });
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(page.locator("#count")).toContainText(/concurso/);
  expect(Object.fromEntries(new URL(page.url()).searchParams), "filters survive a reload").toEqual({ nivel: "superior", uf: "DF" });
  await page.waitForLoadState("networkidle");
  await page.goto("/");
  const first = page.locator("#lista > li.card").first();
  for (const rotulo of ["Inscrições", "Prova", "Taxa", "Isenção", "Remuneração"]) {
    await expect(first.locator("dt", { hasText: rotulo }).first(), `field ${rotulo}`).toBeVisible();
  }
  const text = await page.locator("#lista").innerText();
  expect(text, "a field is either a value or an honest state").toMatch(/Não extraído|Extração em andamento|R\$|\d{2}\/\d{2}/);
  await page.waitForLoadState("networkidle");
  console.log(rec.lines.join("\n"));
  expect(rec.problems, rec.problems.join("\n")).toEqual([]);
});

// Owner-reported bug: the official-edital link showed twice in every card but the first.
// Fresh browser context per path (no cache from an earlier visit). Counts are logged with the URL they come from.
test("preview: exactly one official-edital link per card, with and without filters", async ({ browser }) => {
  expect(base).toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  for (const path of ["/", "/?nivel=superior&uf=DF", "/?carreira=saude"]) {
    const ctx = await browser.newContext({ locale: "pt-BR" });
    try {
      const page = await ctx.newPage();
      const bad: string[] = [];
      page.on("response", (r) => {
        if (r.status() >= 400) bad.push(`${r.request().method()} ${r.url()} ${r.status()}`);
      });
      await page.goto(path);
      const cards = page.locator("#lista > li.card");
      const empty = path !== "/" && (await page.locator("#lista > li.card").count()) === 0;
      if (!empty) await expect(cards.first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      const seen = await cards.evaluateAll((nodes) =>
        nodes.map((n) => ({
          orgao: n.querySelector("h3.orgao")?.textContent ?? "?",
          n: [...n.querySelectorAll("a")].filter((a) => /edital oficial/i.test(a.textContent ?? "")).length,
        })),
      );
      const total = await page.getByRole("link", { name: /Ver edital oficial/ }).count();
      const old = await page.getByRole("link", { name: /Ver no edital oficial/ }).count();
      console.log(`${base}${path}: cards=${seen.length} "Ver edital oficial"=${total} "Ver no edital oficial"=${old}`);
      if (path === "/") expect(seen.length, `${path}: cards rendered`).toBeGreaterThan(0);
      expect(old, `${path}: links 'Ver no edital oficial' (the duplicated old text)`).toBe(0);
      expect(total, `${path}: 'Ver edital oficial' links must equal cards`).toBe(seen.length);
      expect(seen.filter((c) => c.n !== 1).map((c) => `${c.orgao}: ${c.n}`), `${path}: links de edital oficial por card (${seen.map((c) => `${c.orgao}=${c.n}`).join(" | ")})`).toEqual([]);
      for (let i = 0; i < seen.length; i++) {
        const link = cards.nth(i).getByRole("link", { name: /edital oficial/i });
        await expect(link, `${path}: card ${i + 1} link`).toHaveCount(1);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", "noopener noreferrer");
        await expect(link).toHaveAccessibleName(/abre em nova aba/);
      }
      expect(bad, `${path}: responses >= 400`).toEqual([]);
    } finally {
      await ctx.close();
    }
  }
});

test("preview: subscription flow in sandbox through the real /api/* (nothing is delivered)", async ({ page, request }, info) => {
  expect(base).toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  // Guard: never run the flow against anything that could send for real.
  const st = await request.get("/api/status");
  expect(st.status(), "GET /api/status").toBe(200);
  const status = (await st.json()) as { sandbox?: boolean; sendingEnabled?: boolean };
  expect(status.sandbox, "REFUSING to subscribe: /api/status is not sandbox, a real message could be sent").toBe(true);

  const rec = new Recorder(page, new URL(base).origin);
  await page.goto("/?uf=DF");
  await page.locator("a[href='#/assinar']:visible").first().click();
  const h2 = page.locator("#assinatura h2");
  await expect(h2).toHaveText("Receber concursos por e-mail ou WhatsApp");
  await expect(page.locator("#sandbox-aviso")).toHaveText("Modo de teste: nenhuma mensagem real é enviada");
  await page.locator('input[name="contato"]').fill(`teste+${rnd()}@example.invalid`);
  await page.getByLabel("Concordo").check();
  await page.getByRole("button", { name: "Receber concursos", exact: true }).click();
  await expect(h2).toHaveText("Falta confirmar: enviamos um link");
  await expect(page.locator("#outbox .msg")).toHaveCount(1);
  await page.getByRole("link", { name: "Abrir link de confirmação" }).click();
  await expect(h2).toHaveText("Assinatura confirmada");
  expect(page.url(), "token must leave the address bar").toMatch(/#\/assinatura\/confirmar$/);
  await page.getByRole("link", { name: "Gerenciar assinatura" }).click();
  await expect(page.locator(".manage-dl")).toContainText("Estado: DF");
  await page.locator("#cancelar-assinatura").click();
  await page.locator("#cancelar-sim").click();
  await expect(h2).toHaveText("Assinatura cancelada");

  // WhatsApp with a fake +1555555xxxx number.
  await page.waitForLoadState("networkidle");
  await page.goto("/#/assinar");
  await page.waitForLoadState("networkidle");
  await page.reload();
  await page.locator("#assinatura label", { hasText: /^WhatsApp$/ }).click();
  await page.locator('input[name="contato"]').fill("+15555550123");
  await page.getByLabel("Concordo").check();
  await page.getByRole("button", { name: "Receber concursos", exact: true }).click();
  await expect(h2).toHaveText("Falta confirmar: enviamos um link");

  await page.waitForLoadState("networkidle");
  await info.attach("network-console.log", { body: rec.lines.join("\n"), contentType: "text/plain" });
  console.log(rec.lines.join("\n"));
  expect(rec.problems, rec.problems.join("\n")).toEqual([]);
  for (const re of [/^GET \S+\/api\/status 200$/, /^POST \S+\/api\/subscribe 202$/, /^POST \S+\/api\/confirm 200$/, /^GET \S+\/api\/manage\?token=\S+ 200$/, /^POST \S+\/api\/unsubscribe 200$/]) {
    expect(rec.has(re), `request ${re}`).toBe(true);
  }
  for (const icon of ["/favicon.svg", "/apple-touch-icon.png", "/privacidade.html"]) {
    const r = await request.get(icon);
    expect(r.status(), `GET ${icon}`).toBe(200);
  }
});
