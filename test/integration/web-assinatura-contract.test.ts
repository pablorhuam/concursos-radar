import { describe, expect, it } from "vitest";
import { createApi, type FetchFn, type SubscribeInput } from "../../web/assinatura.js";
import { EMPTY_FILTERS } from "../../src/core/filters.js";
import { CONSENT_TEXT_VERSION } from "../../src/core/subscription.js";
import { FAKE_EMAIL, FAKE_PHONE, SITE, makeWorld } from "../helpers/subscription-fakes.js";

/**
 * Contract client <-> server: the web client (web/assinatura.ts) talks to the REAL API handler through a fetch adapter,
 * in sandbox and non-sandbox modes. A schema drift on either side fails here, not in production.
 */
function adapter(world: ReturnType<typeof makeWorld>): FetchFn {
  return async (input, init) => {
    const u = new URL(input, SITE);
    const r = await world.call(init?.method ?? "GET", u.pathname, init?.body ? JSON.parse(String(init.body)) : undefined, {
      query: Object.fromEntries(u.searchParams),
      headers: { origin: SITE },
    });
    return new Response(r.body, { status: r.status, headers: r.headers });
  };
}

const sub = (channel: "email" | "whatsapp", contact: string): SubscribeInput => ({ channel, contact, frequency: "diaria" as const, filters: { ...EMPTY_FILTERS, uf: "DF", niveis: ["superior"] }, consentTextVersion: CONSENT_TEXT_VERSION });

describe("web client against the real handler", () => {
  it("sandbox: status, subscribe, outbox, confirm, manage, update, unsubscribe (email and whatsapp)", async () => {
    for (const [channel, contact] of [["email", FAKE_EMAIL], ["whatsapp", FAKE_PHONE]] as const) {
      const w = makeWorld({ sandbox: true });
      const api = createApi(adapter(w));
      const st = await api.status();
      expect(st).toMatchObject({ kind: "ok", data: { sandbox: true, sendingEnabled: false, consentTextVersion: CONSENT_TEXT_VERSION } });
      const s = await api.subscribe(sub(channel, contact));
      if (s.kind !== "ok") throw new Error(s.kind);
      expect(s.data.sandbox).toBe(true);
      expect(s.data.confirmToken).toBeTruthy();
      const box = await api.outbox(s.data.manageToken!);
      expect(box.kind === "ok" && box.data.messages[0]?.kind).toBe("confirmacao");
      const c = await api.confirm(s.data.confirmToken!);
      if (c.kind !== "ok") throw new Error(c.kind);
      expect((await api.confirm(s.data.confirmToken!)).kind).toBe("token");
      const m = await api.manage(c.data.manageToken);
      expect(m.kind === "ok" && m.data.subscription).toMatchObject({ status: "ativo", channel, frequency: "diaria" as const, filters: { uf: "DF", niveis: ["superior"] } });
      const u = await api.update(c.data.manageToken, { frequency: "semanal", filters: { ...EMPTY_FILTERS, carreiras: ["juridica"] } });
      expect(u.kind === "ok" && u.data.subscription).toMatchObject({ frequency: "semanal", filters: { carreiras: ["juridica"], uf: "" } });
      expect((await api.unsubscribe(c.data.manageToken)).kind).toBe("ok");
      expect((await api.unsubscribe(c.data.manageToken)).kind).toBe("ok");
      const after = await api.manage(c.data.manageToken);
      expect(after.kind === "ok" && after.data.subscription.status).toBe("cancelado");
    }
  });

  it("non-sandbox with sending on: uniform {ok:true}, no tokens, outbox route unavailable", async () => {
    const w = makeWorld({ sandbox: false, sendingEnabled: true });
    const api = createApi(adapter(w));
    expect(await api.status()).toMatchObject({ kind: "ok", data: { sandbox: false, sendingEnabled: true } });
    const s = await api.subscribe(sub("email", FAKE_EMAIL));
    expect(s).toEqual({ kind: "ok", data: { ok: true } });
    expect((await api.outbox("x".repeat(40))).kind).toBe("indisponivel");
  });

  it("non-sandbox with sending off: signup is closed and nothing is stored", async () => {
    const w = makeWorld({ sandbox: false, sendingEnabled: false });
    const api = createApi(adapter(w));
    expect((await api.subscribe(sub("email", FAKE_EMAIL))).kind).toBe("fechado");
    expect(w.store.subs.size).toBe(0);
  });

  it("rate limit and invalid input map to reader states", async () => {
    const w = makeWorld({ sandbox: true });
    const api = createApi(adapter(w));
    expect((await api.subscribe(sub("email", "no-at"))).kind).toBe("recusado");
    let last = "";
    for (let i = 0; i < 6; i++) last = (await api.subscribe(sub("email", `u${i}@exemplo.invalid`))).kind;
    expect(last).toBe("limite");
  });

  it("a cancelled view parses and never carries the contact", async () => {
    const w = makeWorld({ sandbox: true });
    const api = createApi(adapter(w));
    const s = await api.subscribe(sub("email", FAKE_EMAIL));
    if (s.kind !== "ok") throw new Error(s.kind);
    const c = await api.confirm(s.data.confirmToken!);
    if (c.kind !== "ok") throw new Error(c.kind);
    await api.unsubscribe(c.data.manageToken);
    const m = await api.manage(c.data.manageToken);
    expect(m.kind).toBe("ok");
    if (m.kind === "ok") expect(JSON.stringify(m.data)).not.toContain("exemplo.invalid");
  });
});
