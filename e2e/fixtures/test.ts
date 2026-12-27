import { test as base, expect, type Page, type Route } from "@playwright/test";
import { makeEditais, makeMeta } from "./data.js";

interface Allowed {
  url: RegExp;
  status: number;
}

/**
 * Records every console message and network response as "METHOD URL STATUS" and fails the test on any
 * console error, page error, failed request, response with status >= 400 or request leaving the origin.
 * A test that expects an error response (for example the 500 error state) declares it with allow().
 */
export class Recorder {
  readonly lines: string[] = [];
  readonly problems: string[] = [];
  private readonly allowed: Allowed[] = [];

  constructor(page: Page, private readonly origin: string) {
    page.on("response", (res) => {
      const req = res.request();
      this.lines.push(`${req.method()} ${res.url()} ${res.status()}`);
      if (res.status() >= 400 && !this.isAllowed(res.url(), res.status())) {
        this.problems.push(`HTTP ${req.method()} ${res.url()} ${res.status()}`);
      }
    });
    page.on("request", (req) => {
      const u = req.url();
      if (!u.startsWith(this.origin) && !u.startsWith("data:")) this.problems.push(`EXTERNAL ${req.method()} ${u}`);
    });
    page.on("requestfailed", (req) => {
      this.problems.push(`FAILED ${req.method()} ${req.url()} ${req.failure()?.errorText ?? ""}`);
    });
    page.on("console", (msg) => {
      this.lines.push(`console.${msg.type()} ${msg.text()} (${msg.location().url})`);
      if (msg.type() !== "error") return;
      // Chromium reports a failed HTTP response as a console error; it is expected when allowed.
      const loc = msg.location().url;
      const status = /status of (\d{3})/.exec(msg.text())?.[1];
      if (loc && status && this.isAllowed(loc, Number(status))) return;
      this.problems.push(`CONSOLE ${msg.text()} (${loc})`);
    });
    page.on("pageerror", (err) => this.problems.push(`PAGEERROR ${err.message}`));
  }

  allow(url: RegExp, status: number): void {
    this.allowed.push({ url, status });
  }

  private isAllowed(url: string, status: number): boolean {
    return this.allowed.some((a) => a.url.test(url) && a.status === status);
  }

  has(line: RegExp): boolean {
    return this.lines.some((l) => line.test(l));
  }
}

export interface Served {
  editais?: unknown;
  meta?: unknown;
  /** Replaces the default handler for editais.json / meta.json. */
  editaisHandler?: (route: Route) => Promise<void> | void;
  metaHandler?: (route: Route) => Promise<void> | void;
}

export const test = base.extend<{ rec: Recorder; serve: (s?: Served) => Promise<{ now: Date }> }>({
  rec: async ({ page, baseURL }, use, testInfo) => {
    const rec = new Recorder(page, new URL(baseURL ?? "http://127.0.0.1").origin);
    await use(rec);
    await testInfo.attach("network-console.log", { body: rec.lines.join("\n"), contentType: "text/plain" });
    expect(rec.problems, `console/network problems:\n${rec.problems.join("\n")}\nlog:\n${rec.lines.join("\n")}`).toEqual([]);
  },
  serve: async ({ page, rec }, use) => {
    void rec;
    await use(async (s = {}) => {
      const now = new Date();
      const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      await page.route("**/editais.json", (route) => (s.editaisHandler ? s.editaisHandler(route) : json(route, s.editais ?? { editais: makeEditais(now) })));
      await page.route("**/meta.json", (route) => (s.metaHandler ? s.metaHandler(route) : json(route, s.meta ?? makeMeta(now))));
      return { now };
    });
  },
});

export { expect };

/** Opens the filter panel when it is a bottom sheet (phones). On wide screens it is always open. */
export async function openFilters(page: Page): Promise<void> {
  const toggle = page.locator("#filtros-toggle");
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

export async function closeFilters(page: Page): Promise<void> {
  const toggle = page.locator("#filtros-toggle");
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) === "true") await page.locator("#fechar").click();
}

export const chip = (page: Page, nome: string) => page.getByRole("button", { name: new RegExp(`^${nome} \\d+`) });
