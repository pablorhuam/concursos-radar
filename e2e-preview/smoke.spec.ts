import { expect, test } from "@playwright/test";
import { Recorder } from "../e2e/fixtures/test.js";

const base = process.env["PREVIEW_URL"] ?? "";
const expectSample = process.env["EXPECT_SAMPLE"] === "true";

// Outside CI an unset URL skips; in CI (or with a wrong URL) the test fails instead of passing silently.
test.skip(base === "" && !process.env["CI"], "PREVIEW_URL is not set");

test("preview serves the page, the data files and security headers without console or network errors", async ({ page, request }, info) => {
  expect(base, "PREVIEW_URL must be the CloudFront URL").toMatch(/^https:\/\/[a-z0-9.-]+\.cloudfront\.net\/?$/);
  const rec = new Recorder(page, new URL(base).origin);
  await page.goto("/");
  await expect(page.locator("#updated")).toHaveText(/^Atualizado em \d{2}\/\d{2} \d{2}:\d{2} \(horário de Brasília\)$/);
  await expect(page.locator("#resultados")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await info.attach("network-console.log", { body: rec.lines.join("\n"), contentType: "text/plain" });
  expect(rec.problems, rec.problems.join("\n")).toEqual([]);
  expect(rec.has(/^GET \S+\/editais\.json 200$/)).toBe(true);
  expect(rec.has(/^GET \S+\/meta\.json 200$/)).toBe(true);
  expect(rec.has(/^GET \S+\/favicon\.svg 200$/)).toBe(true);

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
