import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { Recorder } from "../e2e/fixtures/test.js";

const base = process.env["PREVIEW_URL"] ?? "";
const expectSample = process.env["EXPECT_SAMPLE"] === "true";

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
  const body = (await meta.json()) as { sample: boolean; banner?: string };
  if (expectSample) {
    expect(body.sample).toBe(true);
    await expect(page.getByRole("heading", { name: "Dados de amostra, não são editais reais" })).toBeVisible();
    const editais = await request.get("/editais.json");
    expect(editais.status(), "GET /editais.json status").toBe(200);
    expect(((await editais.json()) as { editais: unknown[] }).editais.length).toBeGreaterThan(0);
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
