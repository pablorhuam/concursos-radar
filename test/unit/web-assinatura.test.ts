import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_FILTERS } from "../../src/core/filters.js";
import { CONSENT_TEXT_VERSION } from "../../src/core/subscription.js";
import { CONSENT_TEXT, checkContact, API_TIMEOUT_MS, createApi, hashWithoutToken, mensagemErro, parseRoute, resumoFiltros, semFiltros, type FetchFn } from "../../web/assinatura.js";

const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789_-AB";
const reply = (status: number, body: unknown, raw = false): FetchFn => async () => new Response(raw ? String(body) : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("routes and tokens", () => {
  it("parses the PAGE_LINKS routes and keeps the token only in the result", () => {
    expect(parseRoute("")).toEqual({ name: "lista" });
    expect(parseRoute("#/outra")).toEqual({ name: "lista" });
    expect(parseRoute("#/assinar")).toEqual({ name: "assinar" });
    expect(parseRoute(`#/assinatura/confirmar/${TOKEN}`)).toEqual({ name: "confirmar", token: TOKEN });
    expect(parseRoute(`#/assinatura/gerenciar/${encodeURIComponent(`${TOKEN}.x`)}`)).toEqual({ name: "gerenciar", token: `${TOKEN}.x` });
    expect(parseRoute(`#/assinatura/cancelar/${TOKEN}`)).toEqual({ name: "cancelar", token: TOKEN });
  });
  it("malformed or missing tokens become null, never a throw", () => {
    expect(parseRoute("#/assinatura/cancelar/curto")).toEqual({ name: "cancelar", token: null });
    expect(parseRoute("#/assinatura/cancelar/%E0%A4%A")).toEqual({ name: "cancelar", token: null });
    expect(parseRoute("#/assinatura/gerenciar")).toEqual({ name: "gerenciar", token: null });
    expect(parseRoute(`#/assinatura/gerenciar/${TOKEN}/extra`)).toEqual({ name: "lista" });
  });
  it("the address after reading has no token", () => {
    for (const name of ["confirmar", "gerenciar", "cancelar"] as const) {
      const h = hashWithoutToken({ name, token: TOKEN });
      expect(h).toBe(`#/assinatura/${name}`);
      expect(h).not.toContain(TOKEN);
      expect(parseRoute(h)).toEqual({ name, token: null });
    }
    expect(hashWithoutToken({ name: "assinar" })).toBe("#/assinar");
  });
});

describe("contact validation uses the server normalisation", () => {
  it("email", () => {
    expect(checkContact("email", " Teste+A@Example.invalid ")).toEqual({ ok: true, value: "teste+a@example.invalid" });
    for (const bad of ["", "x", "a@b", "a@@b.com", "a b@c.com", "a@c.com\nBcc: x@y.com"]) expect(checkContact("email", bad).ok, bad).toBe(false);
  });
  it("whatsapp E.164", () => {
    expect(checkContact("whatsapp", "+1 555 555 0100")).toEqual({ ok: true, value: "+15555550100" });
    expect(checkContact("whatsapp", "(11) 91234-5678")).toEqual({ ok: true, value: "+5511912345678" });
    for (const bad of ["", "12345", "+0123456789", "abc", "+1555555010099999"]) expect(checkContact("whatsapp", bad).ok, bad).toBe(false);
  });
});

describe("filters summary and consent", () => {
  it("lists only active filters in plain words", () => {
    expect(semFiltros(EMPTY_FILTERS)).toBe(true);
    const f = { ...EMPTY_FILTERS, uf: "DF", niveis: ["superior", "medio"], carreiras: ["juridica"], cargo: "analista" };
    expect(resumoFiltros(f, (id) => `C:${id}`)).toEqual(["Carreira: C:juridica", "Nível: Superior, Médio", "Estado: DF", "Cargo: analista"]);
  });
  it("consent text states purpose and how to cancel, and the version constant is the one sent", () => {
    expect(CONSENT_TEXT).toMatch(/Autorizo o envio dos concursos que combinam com os filtros escolhidos/);
    expect(CONSENT_TEXT).toMatch(/cancelar quando quiser/);
    expect(CONSENT_TEXT_VERSION).toBe("2026-01");
  });
});

describe("API client error semantics", () => {
  it("403/404 are never parsed (CloudFront serves index.html with 404)", async () => {
    let parsed = false;
    const f: FetchFn = async () => ({ status: 404, ok: false, json: async () => ((parsed = true), {}) }) as unknown as Response;
    expect(await createApi(f).status()).toEqual({ kind: "indisponivel" });
    expect(parsed).toBe(false);
    expect(await createApi(reply(403, { ok: false, code: "proibido" })).status()).toEqual({ kind: "indisponivel" });
  });
  it("maps statuses", async () => {
    const sub = { channel: "email", contact: "a@b.invalid", frequency: "diaria", filters: EMPTY_FILTERS, consentTextVersion: "2026-01" } as const;
    expect((await createApi(reply(503, { ok: false, code: "envio_desativado" })).subscribe(sub)).kind).toBe("fechado");
    expect((await createApi(reply(429, { ok: false, code: "muitas_tentativas" })).subscribe(sub)).kind).toBe("limite");
    expect((await createApi(reply(400, { ok: false, code: "token_invalido" })).confirm(TOKEN)).kind).toBe("token");
    expect((await createApi(reply(400, { ok: false, code: "requisicao_invalida" })).subscribe(sub)).kind).toBe("recusado");
    expect((await createApi(reply(500, { ok: false, code: "erro_interno" })).subscribe(sub)).kind).toBe("servidor");
    expect((await createApi(reply(200, "<!doctype html>", true)).status()).kind).toBe("servidor");
    expect((await createApi(reply(200, { ok: true, sandbox: "yes" })).status()).kind).toBe("servidor");
    expect((await createApi(async () => Promise.reject(new TypeError("offline"))).status()).kind).toBe("rede");
  });
  it("sends JSON, no credentials and the consent literal; tokens are URL-encoded", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const f: FetchFn = async (url, init) => (seen.push({ url, init: init ?? {} }), new Response(JSON.stringify({ ok: false, code: "token_invalido" }), { status: 400 }));
    const api = createApi(f);
    await api.subscribe({ channel: "email", contact: "a@b.invalid", frequency: "semanal", filters: EMPTY_FILTERS, consentTextVersion: "2026-01" });
    await api.manage("a.b/c");
    expect(seen[0]?.init.credentials).toBe("omit");
    expect(JSON.parse(String(seen[0]?.init.body))).toMatchObject({ consent: true, consentTextVersion: "2026-01", channel: "email" });
    expect(seen[1]?.url).toBe("/api/manage?token=a.b%2Fc");
  });
  it("every failure has a reader message and none echoes data", () => {
    for (const k of ["limite", "rede", "fechado", "indisponivel", "token", "recusado", "servidor"] as const) {
      const m = mensagemErro(k);
      expect(m.titulo.length).toBeGreaterThan(3);
      expect(m.texto).not.toMatch(/@|\+\d{6}/);
    }
  });
});

describe("request timeout (a hung API must end in a visible failure, never in endless loading)", () => {
  afterEach(() => vi.useRealTimers());
  /** fetch that never answers, but honours the abort signal like the real one. */
  const hanging = (): FetchFn => (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });

  it("documents a default of 10 s", () => {
    expect(API_TIMEOUT_MS).toBe(10_000);
  });
  it("a fetch that never resolves becomes {kind:'tempo'} after the timeout, for GET and POST", async () => {
    vi.useFakeTimers();
    const api = createApi(hanging(), { timeoutMs: 5_000 });
    let got: unknown = "pending";
    void api.status().then((r) => (got = r));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(got).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual({ kind: "tempo" });
    let post: unknown = "pending";
    void api.confirm(TOKEN).then((r) => (post = r));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(post).toEqual({ kind: "tempo" });
  });
  it("a fetch that never resolves and ignores the signal still ends at the timeout", async () => {
    vi.useFakeTimers();
    let got: unknown = "pending";
    void createApi(() => new Promise<Response>(() => undefined), { timeoutMs: 1_000 }).status().then((r) => (got = r));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(got).toEqual({ kind: "tempo" });
  });
  it("a fast answer is not affected and the timer is cleared", async () => {
    vi.useFakeTimers();
    const r = await createApi(reply(200, { ok: true, sandbox: true, sendingEnabled: false, consentTextVersion: "2026-01" }), { timeoutMs: 1_000 }).status();
    expect(r.kind).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("the timeout message is its own, in Portuguese, and offers retry", () => {
    const m = mensagemErro("tempo");
    expect(m.titulo).toBe("Demorou demais");
    expect(m.texto).toMatch(/tente de novo/i);
    expect(m.retry).toBe(true);
  });
});
