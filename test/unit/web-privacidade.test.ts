import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONFIRM_TTL_MS, CONSENT_TEXT_VERSION } from "../../src/core/subscription.js";
import { OUTBOX_TTL_SECONDS } from "../../src/messaging/fake-sender.js";

const page = readFileSync(new URL("../../web/privacidade.html", import.meta.url), "utf8");
const index = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
const csp = (h: string) => /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(h)?.[1];

describe("privacy page", () => {
  it("uses the same CSP as the app and has no inline script or style", () => {
    expect(csp(page)).toBe(csp(index));
    expect(csp(page)).toContain("default-src 'none'");
    expect(page).not.toMatch(/<script/i);
    expect(page).not.toMatch(/<style|style="|onclick=/i);
  });
  it("numbers match the code (confirmation window, outbox retention, consent version)", () => {
    expect(CONFIRM_TTL_MS).toBe(48 * 3_600_000);
    expect(page).toContain("48 horas");
    expect(OUTBOX_TTL_SECONDS).toBe(7 * 86_400);
    expect(page).toContain("7 dias");
    expect(page).toContain("30 dias");
    expect(page).toContain(CONSENT_TEXT_VERSION);
  });
  it("covers purpose, legal basis, retention, rights and security", () => {
    for (const w of ["consentimento", "art. 7º, I", "art. 18", "ANPD", "Amazon SES", "HTTPS", "nunca é gravado em registros técnicos"]) expect(page).toContain(w);
  });
  it("names the controller and the interim contact path (docs/LGPD.md decision)", () => {
    for (const w of ["responsável pelo tratamento é o dono deste site", "antes de o envio real ser ligado", "issues do repositório"]) expect(page).toContain(w);
  });
});
