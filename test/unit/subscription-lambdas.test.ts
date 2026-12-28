import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handler as apiHandler } from "../../src/subscriptions/lambda-api.js";
import { parseEditais } from "../../src/subscriptions/lambda-digest.js";
import { buildRuntime } from "../../src/subscriptions/runtime.js";
import { makeEdital } from "./helpers.js";

const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

describe("Function URL adapter (payload v2)", () => {
  beforeEach(() => {
    vi.stubEnv("SUBSCRIBERS_TABLE", "tbl");
    vi.stubEnv("SITE_BASE_URL", "https://site.example.invalid");
    vi.stubEnv("SUBSCRIPTION_MODE", "sandbox");
    vi.stubEnv("ORIGIN_VERIFY", "secret-guid");
    vi.stubEnv("AWS_REGION", "us-east-1");
  });
  afterEach(() => vi.unstubAllEnvs());
  const ev = (over: Record<string, unknown> = {}) => ({
    rawPath: "/api/status",
    headers: { "X-Origin-Verify": "secret-guid" },
    requestContext: { http: { method: "GET", sourceIp: "198.51.100.1" } },
    ...over,
  });

  it("maps the event, checks the origin-verify header case-insensitively and returns status/headers/body", async () => {
    const ok = await apiHandler(ev());
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ ok: true, sandbox: true, sendingEnabled: false });
    expect(ok.headers["cache-control"]).toBe("no-store");
    const denied = await apiHandler(ev({ headers: { "x-origin-verify": "wrong" } }));
    expect(denied.statusCode).toBe(403);
  });

  it("fails closed when ORIGIN_VERIFY is not configured instead of skipping the check", async () => {
    vi.stubEnv("ORIGIN_VERIFY", "");
    await expect(apiHandler(ev())).rejects.toThrow(/ORIGIN_VERIFY/);
  });

  it("refuses an oversized body before decoding it and rejects a bad content type with 415", async () => {
    const big = await apiHandler(ev({ rawPath: "/api/subscribe", requestContext: { http: { method: "POST" } }, headers: { "x-origin-verify": "secret-guid", "content-type": "application/json" }, body: "x".repeat(9000) }));
    expect(big.statusCode).toBe(413);
    const bad = await apiHandler(ev({ rawPath: "/api/subscribe", requestContext: { http: { method: "POST" } }, headers: { "x-origin-verify": "secret-guid", "content-type": "text/plain" }, body: "{}" }));
    expect(bad.statusCode).toBe(415);
  });

  it("decodes a base64 body", async () => {
    const body = Buffer.from("{not json").toString("base64");
    const r = await apiHandler(ev({ rawPath: "/api/confirm", requestContext: { http: { method: "POST" } }, headers: { "x-origin-verify": "secret-guid", "content-type": "application/json" }, body, isBase64Encoded: true }));
    expect(r.statusCode).toBe(400);
    expect(JSON.parse(r.body)).toEqual({ ok: false, code: "requisicao_invalida" });
  });
});

describe("runtime wiring", () => {
  it("builds the FakeSender when SENDING_ENABLED is absent or false, without reading SSM", async () => {
    vi.stubEnv("AWS_REGION", "us-east-1");
    for (const flag of [undefined, "false"]) {
      const rt = await buildRuntime({ SUBSCRIBERS_TABLE: "t", SITE_BASE_URL: "https://s.example.invalid", SUBSCRIPTION_MODE: "live", ...(flag ? { SENDING_ENABLED: flag } : {}) });
      expect(rt.sendingEnabled).toBe(false);
      expect(rt.sandbox).toBe(false);
      expect(rt.sender.constructor.name).toBe("FakeSender");
      await expect(rt.pepper.get()).rejects.toThrow(/PEPPER_PARAM/); // outside the sandbox there is no silent fallback
    }
    vi.unstubAllEnvs();
  });
});

describe("digest input file", () => {
  it("reads the current envelope and the legacy bare array, skipping invalid items", () => {
    const e = makeEdital();
    expect(parseEditais(enc({ editais: [e, { id: 1 }] }))).toHaveLength(1);
    expect(parseEditais(enc([e]))).toHaveLength(1);
    expect(parseEditais(enc({ editais: [] }))).toEqual([]);
  });
  it("throws on a missing, unreadable or fully invalid file so no window is closed by mistake", () => {
    expect(() => parseEditais(null)).toThrow();
    expect(() => parseEditais(new TextEncoder().encode("<html>"))).toThrow();
    expect(() => parseEditais(enc({ foo: 1 }))).toThrow();
    expect(() => parseEditais(enc({ editais: [{ id: 1 }] }))).toThrow();
  });
});
