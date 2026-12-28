import { defineConfig, devices } from "@playwright/test";

// Smoke against a deployed preview. PREVIEW_URL is the CloudFront URL (stack output SiteUrl).
const url = process.env["PREVIEW_URL"] ?? "";

export default defineConfig({
  testDir: "e2e-preview",
  testMatch: "**/*.spec.ts",
  retries: 0,
  forbidOnly: true,
  reporter: [["list"]],
  use: { baseURL: url, locale: "pt-BR", timezoneId: "America/Sao_Paulo" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], browserName: "chromium" } },
    { name: "iphone", use: { ...devices["iPhone 13"], browserName: "chromium", defaultBrowserType: "chromium" } },
  ],
});
