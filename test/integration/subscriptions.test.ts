import { describe, expect, it } from "vitest";
import {
  apiErrorSchema,
  confirmResponseSchema,
  manageResponseSchema,
  outboxResponseSchema,
  statusResponseSchema,
  subscribeResponseSchema,
  unsubscribeResponseSchema,
} from "../../src/core/subscription-api.js";
import { DIGEST_CAP } from "../../src/core/subscription.js";
import { runDigest, LEASE_MS } from "../../src/subscriptions/digest.js";
import { LIMITS } from "../../src/subscriptions/service.js";
import { FAKE_EMAIL, FAKE_EMAIL_2, FAKE_PHONE, ORIGIN_SECRET, PEPPER, RecordingSender, SITE, makeWorld, signupBody } from "../helpers/subscription-fakes.js";
import { makeEdital } from "../unit/helpers.js";

type World = ReturnType<typeof makeWorld>;
const H = 3_600_000;
const json = (r: { body: string }) => JSON.parse(r.body) as Record<string, unknown>;
const digestDeps = (w: World) => ({ store: w.store, sender: w.sender, pepper: PEPPER, clock: w.clock, siteBaseUrl: async () => SITE, log: w.log });
const edital = (id: string, iso: string, over = {}) => makeEdital({ id, coletadoEm: iso, titulo: `Concurso ${id}`, ...over });

async function subscribeAndConfirm(w: World, over: Record<string, unknown> = {}) {
  const sub = await w.call("POST", "/api/subscribe", signupBody(over));
  const sb = subscribeResponseSchema.parse(json(sub));
  const conf = await w.call("POST", "/api/confirm", { token: sb.confirmToken });
  return { sub, conf, manageToken: confirmResponseSchema.parse(json(conf)).manageToken, subscribeBody: sb };
}

describe("flow: subscribe -> confirm -> manage -> digest -> unsubscribe (API contract + FakeSender)", () => {
  it("runs the whole user flow and every response matches the shared schemas", async () => {
    const w = makeWorld();
    expect(statusResponseSchema.parse(json(await w.call("GET", "/api/status")))).toEqual({ ok: true, sandbox: true, sendingEnabled: false, consentTextVersion: "2026-01" });

    const sub = await w.call("POST", "/api/subscribe", signupBody());
    expect(sub.status).toBe(202);
    expect(sub.headers["cache-control"]).toBe("no-store");
    const sb = subscribeResponseSchema.parse(json(sub));
    expect(sb.sandbox).toBe(true);
    expect(sb.confirmToken).toBeTruthy();

    // Pending: nothing is delivered and the profile is not active.
    const pending = manageResponseSchema.parse(json(await w.call("GET", "/api/manage", undefined, { query: { token: sb.manageToken as string } })));
    expect(pending.subscription).toMatchObject({ status: "pendente", channel: "email", contactMasked: "f***@e***.invalid", frequency: "diaria" });
    w.clock.advance(H);
    expect((await runDigest(digestDeps(w), [edital("e1", "2026-01-05T12:30:00Z")])).sent).toBe(0);

    const conf = await w.call("POST", "/api/confirm", { token: sb.confirmToken });
    expect(conf.status).toBe(200);
    const { manageToken } = confirmResponseSchema.parse(json(conf));

    // The fake outbox holds the confirmation (what the provider would have sent), contact masked.
    const box = outboxResponseSchema.parse(json(await w.call("GET", "/api/sandbox/outbox", undefined, { query: { manageToken } })));
    expect(box.messages).toHaveLength(1);
    expect(box.messages[0]).toMatchObject({ kind: "confirmacao", channel: "email", toMasked: "f***@e***.invalid" });
    expect(box.messages[0]?.text).toContain(`${SITE}/#/assinatura/confirmar/${sb.confirmToken}`);
    expect(JSON.stringify(box)).not.toContain(FAKE_EMAIL);

    // Manage: change frequency and filters.
    const upd = await w.call("POST", "/api/manage", { token: manageToken, frequency: "cada-atualizacao", filters: { uf: "RJ" } });
    const updated = manageResponseSchema.parse(json(upd));
    expect(updated.subscription).toMatchObject({ status: "ativo", frequency: "cada-atualizacao" });
    expect(updated.subscription.filters.uf).toBe("RJ");
    expect(updated.subscription.filters.carreiras).toEqual([]);

    // Digest honours the new filters: only the RJ edital is delivered.
    w.clock.advance(H);
    const list = [edital("sp", "2026-01-05T13:00:00Z", { uf: "SP" }), edital("rj", "2026-01-05T13:00:00Z", { uf: "RJ" })];
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ due: 1, sent: 1, failed: 0 });
    const digest = outboxResponseSchema.parse(json(await w.call("GET", "/api/sandbox/outbox", undefined, { query: { manageToken } }))).messages.find((m) => m.kind === "digest");
    expect(digest?.text).toContain("Concurso rj");
    expect(digest?.text).not.toContain("Concurso sp");
    expect(digest?.text).toContain("/#/assinatura/cancelar/");

    // Unsubscribe: one step, idempotent; afterwards nothing is sent.
    const un1 = await w.call("POST", "/api/unsubscribe", { token: manageToken });
    const un2 = await w.call("POST", "/api/unsubscribe", { token: manageToken });
    expect(unsubscribeResponseSchema.parse(json(un1))).toEqual({ ok: true, status: "cancelado" });
    expect(json(un2)).toEqual(json(un1));
    w.clock.advance(7 * 24 * H);
    const before = (w.store.outbox.get([...w.store.subs.keys()][0] as string) ?? []).length;
    expect(await runDigest(digestDeps(w), [edital("late", "2026-01-12T10:00:00Z", { uf: "RJ" })])).toMatchObject({ due: 0, sent: 0 });
    expect((w.store.outbox.get([...w.store.subs.keys()][0] as string) ?? []).length).toBe(before);
  });

  it("changing the contact needs a new confirmation on the new contact and revokes the old links", async () => {
    const w = makeWorld();
    const { manageToken } = await subscribeAndConfirm(w);
    const r = manageResponseSchema.parse(json(await w.call("POST", "/api/manage", { token: manageToken, channel: "email", contact: FAKE_EMAIL_2 })));
    expect(r.confirmationSent).toBe(true);
    expect(r.subscription.contactMasked).toBe("f***@e***.invalid"); // still the old contact until confirmed
    expect(r.subscription.pending).toEqual({ channel: "email", contactMasked: "c***@e***.invalid" });
    const confirmed = confirmResponseSchema.parse(json(await w.call("POST", "/api/confirm", { token: r.confirmToken })));
    expect(confirmed.manageToken).not.toBe(manageToken);
    expect(json(await w.call("GET", "/api/manage", undefined, { query: { token: manageToken } }))).toEqual({ ok: false, code: "token_invalido" });
    const now = manageResponseSchema.parse(json(await w.call("GET", "/api/manage", undefined, { query: { token: confirmed.manageToken } })));
    expect(now.subscription.contactMasked).toBe("c***@e***.invalid");
    expect(now.subscription.pending).toBeUndefined();
  });

  it("switching to WhatsApp works with an E.164 number and the digest goes to that channel", async () => {
    const sender = new RecordingSender();
    const w = makeWorld({ sender });
    const sub = await w.call("POST", "/api/subscribe", signupBody({ channel: "whatsapp", contact: "(11) 90000-0001", frequency: "cada-atualizacao", filters: {} }));
    const tok = subscribeResponseSchema.parse(json(sub)).confirmToken;
    await w.call("POST", "/api/confirm", { token: tok });
    expect(sender.calls[0]).toMatchObject({ channel: "whatsapp", to: FAKE_PHONE });
    w.clock.advance(H);
    await runDigest(digestDeps(w), [edital("a", "2026-01-05T12:30:00Z")]);
    expect(sender.calls[1]).toMatchObject({ channel: "whatsapp", to: FAKE_PHONE });
    expect(sender.calls[1]?.message.whatsappParams[0]).toBe("1 edital novo para os seus filtros");
  });
});

describe("opt-in, expiry and retention", () => {
  it("unconfirmed subscribers never receive a digest and expire after 48h (token and profile removed)", async () => {
    const w = makeWorld();
    const sub = subscribeResponseSchema.parse(json(await w.call("POST", "/api/subscribe", signupBody({ frequency: "cada-atualizacao" }))));
    const id = [...w.store.subs.keys()][0] as string;
    w.clock.advance(47 * H);
    expect((await runDigest(digestDeps(w), [edital("a", "2026-01-06T10:00:00Z")])).sent).toBe(0);
    expect(w.store.subs.has(id)).toBe(true);
    w.clock.advance(1 * H);
    expect(await runDigest(digestDeps(w), [])).toMatchObject({ sent: 0, expiredPending: 1 });
    expect(w.store.subs.size).toBe(0);
    expect(w.store.tokens.size).toBe(0);
    expect(w.store.contacts.size).toBe(0);
    expect(json(await w.call("POST", "/api/confirm", { token: sub.confirmToken }))).toEqual({ ok: false, code: "token_invalido" });
  });

  it("the confirmation token is valid up to 48h minus 1 ms and invalid from 48h, and works once", async () => {
    const w = makeWorld();
    const a = subscribeResponseSchema.parse(json(await w.call("POST", "/api/subscribe", signupBody())));
    w.clock.advance(48 * H - 1);
    expect((await w.call("POST", "/api/confirm", { token: a.confirmToken })).status).toBe(200);
    expect(json(await w.call("POST", "/api/confirm", { token: a.confirmToken }))).toEqual({ ok: false, code: "token_invalido" });

    const w2 = makeWorld();
    const b = subscribeResponseSchema.parse(json(await w2.call("POST", "/api/subscribe", signupBody())));
    w2.clock.advance(48 * H);
    expect((await w2.call("POST", "/api/confirm", { token: b.confirmToken })).status).toBe(400);
  });

  it("stores only the hash of the confirmation token and never a manage token", async () => {
    const w = makeWorld();
    const sb = subscribeResponseSchema.parse(json(await w.call("POST", "/api/subscribe", signupBody())));
    const dump = w.store.dump().replace(/"text":"[^"]*"/g, ""); // outbox text carries the link by design (fake, 7 days)
    expect(dump).not.toContain(sb.confirmToken as string);
    expect(dump).not.toContain(sb.manageToken as string);
    expect([...w.store.tokens.keys()][0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("unsubscribe purges the contact at once, keeps only a keyed hash as suppression and blocks re-adding", async () => {
    const w = makeWorld();
    const { manageToken } = await subscribeAndConfirm(w);
    await w.call("POST", "/api/unsubscribe", { token: manageToken });
    const sub = [...w.store.subs.values()][0];
    expect(sub).toMatchObject({ status: "cancelado" });
    expect(sub?.contact).toBeUndefined();
    expect(sub?.ttl).toBe(Math.floor(w.clock.nowMs() / 1000) + LIMITS.cancelledRetentionDays * 86_400);
    expect(w.store.contacts.size).toBe(0);
    expect(w.store.suppressed.size).toBe(1);
    expect(w.store.dump()).not.toContain(FAKE_EMAIL);
    const again = subscribeResponseSchema.parse(json(await w.call("POST", "/api/subscribe", signupBody())));
    expect(again.confirmToken).toBeUndefined(); // suppressed: same 202, nothing issued, nothing sent
    expect(w.store.subs.size).toBe(1);
  });

  it("a purged profile still answers unsubscribe with ok (idempotent for old links) but a forged token for a live one is refused", async () => {
    const w = makeWorld();
    const { manageToken } = await subscribeAndConfirm(w);
    const [id] = manageToken.split(".");
    const forged = `${id}.${"A".repeat(43)}`;
    expect(json(await w.call("POST", "/api/unsubscribe", { token: forged }))).toEqual({ ok: false, code: "token_invalido" });
    expect([...w.store.subs.values()][0]?.status).toBe("ativo");
    await w.call("POST", "/api/unsubscribe", { token: manageToken });
    w.store.subs.clear(); // TTL removed the profile
    expect((await w.call("POST", "/api/unsubscribe", { token: manageToken })).status).toBe(200);
  });

  it("RFC 8058 one-click: POST with List-Unsubscribe=One-Click and the token in the query, no JSON, no Origin", async () => {
    const w = makeWorld();
    const { manageToken } = await subscribeAndConfirm(w);
    const bad = await w.call("POST", "/api/unsubscribe", undefined, { headers: { "content-type": "application/x-www-form-urlencoded" }, rawBody: "x=1", query: { token: manageToken } });
    expect(bad.status).toBe(400);
    const ok = await w.call("POST", "/api/unsubscribe", undefined, { headers: { "content-type": "application/x-www-form-urlencoded" }, rawBody: "List-Unsubscribe=One-Click", query: { token: manageToken } });
    expect(ok.status).toBe(200);
    expect([...w.store.subs.values()][0]?.status).toBe("cancelado");
    // A plain GET never unsubscribes (link scanners prefetch URLs).
    expect((await w.call("GET", "/api/unsubscribe", undefined, { query: { token: manageToken } })).status).toBe(405);
  });
});

describe("public endpoint hardening", () => {
  it("answers 202 with the same body for new, pending, active and suppressed contacts (no enumeration) outside the sandbox", async () => {
    const w = makeWorld({ sandbox: false, sendingEnabled: true, sender: new RecordingSender() });
    const bodies: string[] = [];
    const ask = async (over = {}) => {
      const r = await w.call("POST", "/api/subscribe", signupBody(over), { headers: { "cloudfront-viewer-address": `203.0.113.${bodies.length + 1}:1` } });
      expect(r.status).toBe(202);
      bodies.push(r.body);
    };
    await ask(); // new
    await ask(); // pending (resend)
    const sender = w.sender as RecordingSender;
    const tok = /confirmar\/([A-Za-z0-9_-]+)/.exec(sender.calls[0]?.message.text ?? "")?.[1];
    await w.call("POST", "/api/confirm", { token: tok });
    await ask(); // active
    await ask({ contact: FAKE_EMAIL_2 }); // another new contact
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toBe('{"ok":true}');
  });

  it("outside the sandbox tokens are never echoed, sandbox routes 404 and /api/status says so", async () => {
    const w = makeWorld({ sandbox: false, sendingEnabled: true, sender: new RecordingSender() });
    const r = await w.call("POST", "/api/subscribe", signupBody());
    expect(json(r)).toEqual({ ok: true });
    expect(statusResponseSchema.parse(json(await w.call("GET", "/api/status")))).toMatchObject({ sandbox: false, sendingEnabled: true });
    const out = await w.call("GET", "/api/sandbox/outbox", undefined, { query: { manageToken: "x".repeat(40) } });
    expect(out.status).toBe(404);
    expect(json(out)).toEqual({ ok: false, code: "nao_encontrado" });
    expect(w.store.outbox.size).toBe(0);
  });

  it("with sending off and no sandbox, signup is closed (503) and nothing is stored", async () => {
    const w = makeWorld({ sandbox: false, sendingEnabled: false });
    const r = await w.call("POST", "/api/subscribe", signupBody());
    expect(r.status).toBe(503);
    expect(apiErrorSchema.parse(json(r)).code).toBe("envio_desativado");
    expect(w.store.subs.size).toBe(0);
    expect(w.store.counters.size).toBe(0);
  });

  it(`rate limits signups: ${LIMITS.signupsPerIpHour} per IP per hour, then 429 with Retry-After; another IP is unaffected`, async () => {
    const w = makeWorld();
    for (let i = 0; i < LIMITS.signupsPerIpHour; i++) {
      expect((await w.call("POST", "/api/subscribe", signupBody({ contact: `p${i}.teste@exemplo.invalid` }))).status).toBe(202);
    }
    const blocked = await w.call("POST", "/api/subscribe", signupBody({ contact: "p9.teste@exemplo.invalid" }));
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBe("3600");
    expect(apiErrorSchema.parse(json(blocked)).code).toBe("muitas_tentativas");
    expect((await w.call("POST", "/api/subscribe", signupBody({ contact: "p9.teste@exemplo.invalid" }), { headers: { "cloudfront-viewer-address": "203.0.113.99:1" } })).status).toBe(202);
    w.clock.advance(H); // next hour bucket
    expect((await w.call("POST", "/api/subscribe", signupBody({ contact: "p8.teste@exemplo.invalid" }))).status).toBe(202);
  });

  it("limits confirmation messages per contact per day without changing the answer", async () => {
    const sender = new RecordingSender();
    const w = makeWorld({ sender });
    for (let i = 0; i < 6; i++) {
      const r = await w.call("POST", "/api/subscribe", signupBody(), { headers: { "cloudfront-viewer-address": `203.0.113.${10 + i}:1` } });
      expect(r.status).toBe(202);
    }
    expect(sender.calls).toHaveLength(LIMITS.confirmationsPerContactDay);
  });

  it("caps signups globally per hour to bound cost", async () => {
    const w = makeWorld();
    w.store.counters.set(`global#${Math.floor(w.clock.nowMs() / H)}`, LIMITS.signupsGlobalHour);
    expect((await w.call("POST", "/api/subscribe", signupBody())).status).toBe(429);
  });

  it.each([
    ["wrong content type", () => ({ headers: { "content-type": "text/plain" } }), 415, "tipo_nao_suportado"],
    ["body over 4 KB", () => ({ rawBody: JSON.stringify(signupBody({ contact: "a".repeat(5000) })) }), 413, "corpo_grande"],
    ["invalid JSON", () => ({ rawBody: "{not json" }), 400, "requisicao_invalida"],
    ["unknown field", () => ({ rawBody: JSON.stringify(signupBody({ isAdmin: true })) }), 400, "requisicao_invalida"],
    ["no consent", () => ({ rawBody: JSON.stringify(signupBody({ consent: false })) }), 400, "requisicao_invalida"],
    ["CRLF in the e-mail", () => ({ rawBody: JSON.stringify(signupBody({ contact: "a@exemplo.invalid\r\nBcc: x@exemplo.invalid" })) }), 400, "requisicao_invalida"],
    ["foreign Origin", () => ({ headers: { origin: "https://evil.example.invalid" } }), 403, "origem_invalida"],
    ["missing origin-verify header", () => ({ headers: { "x-origin-verify": "" } }), 403, "proibido"],
    ["wrong origin-verify header", () => ({ headers: { "x-origin-verify": "nope" } }), 403, "proibido"],
  ] as const)("rejects %s", async (_name, extra, status, code) => {
    const w = makeWorld();
    const r = await w.call("POST", "/api/subscribe", signupBody(), extra());
    expect(r.status).toBe(status);
    expect(json(r)).toEqual({ ok: false, code });
    expect(w.store.subs.size).toBe(0);
  });

  it("accepts the site's own Origin and a request with no Origin; refuses wrong methods and unknown routes with constant shapes", async () => {
    const w = makeWorld();
    expect((await w.call("POST", "/api/subscribe", signupBody(), { headers: { origin: SITE } })).status).toBe(202);
    const m = await w.call("GET", "/api/subscribe");
    expect(m.status).toBe(405);
    expect(m.headers["allow"]).toBe("POST");
    expect((await w.call("GET", "/api/nada")).status).toBe(404);
    expect((await w.call("DELETE", "/api/manage")).status).toBe(405);
    // No CORS headers are ever sent.
    for (const r of [m, await w.call("GET", "/api/status")]) expect(Object.keys(r.headers).some((k) => k.startsWith("access-control"))).toBe(false);
  });

  it("a request without the origin-verify secret does no work at all (no store access)", async () => {
    const w = makeWorld();
    const r = await w.call("POST", "/api/subscribe", signupBody(), { headers: { "x-origin-verify": "" } });
    expect(r.status).toBe(403);
    expect(w.store.counters.size).toBe(0);
    expect(ORIGIN_SECRET).not.toBe("");
  });

  it("manage and outbox refuse malformed, forged and unknown tokens with one constant error", async () => {
    const w = makeWorld();
    const { manageToken } = await subscribeAndConfirm(w);
    const [id] = manageToken.split(".");
    for (const t of ["curto", "x".repeat(60), `${id}.${"B".repeat(43)}`, `${"Z".repeat(22)}.${"B".repeat(43)}`]) {
      const g = await w.call("GET", "/api/manage", undefined, { query: { token: t } });
      expect([g.status, g.body]).toEqual([400, '{"ok":false,"code":"token_invalido"}']);
      const o = await w.call("GET", "/api/sandbox/outbox", undefined, { query: { manageToken: t } });
      expect([o.status, o.body]).toEqual([400, '{"ok":false,"code":"token_invalido"}']);
    }
  });

  it("no contact value reaches the logs or any error response, including a provider failure", async () => {
    const sender = new RecordingSender();
    sender.failFor.add(FAKE_EMAIL);
    const w = makeWorld({ sender });
    const responses = [
      await w.call("POST", "/api/subscribe", signupBody()), // provider fails -> 500
      await w.call("POST", "/api/subscribe", signupBody({ contact: `${FAKE_EMAIL}\r\nBcc: x` })),
      await w.call("POST", "/api/subscribe", signupBody({ consent: false })),
    ];
    expect(responses[0]?.status).toBe(500);
    for (const r of responses) {
      expect(r.body).not.toContain("fulano");
      expect(r.body).not.toContain("boom");
    }
    sender.failFor.clear();
    const { manageToken } = await subscribeAndConfirm(w, { contact: FAKE_EMAIL_2 });
    sender.failFor.add(FAKE_EMAIL_2);
    w.clock.advance(H);
    await runDigest(digestDeps(w), [edital("a", "2026-01-05T12:30:00Z")]);
    await w.call("POST", "/api/unsubscribe", { token: manageToken });
    const all = JSON.stringify(w.logs);
    expect(w.logs.length).toBeGreaterThan(3);
    for (const needle of ["fulano", "ciclano", "exemplo.invalid\"", "boom"]) expect(all, needle).not.toContain(needle);
    expect(all).toContain("f***@e***.invalid"); // masked form is what is allowed
  });
});

describe("digest scheduler", () => {
  const mk = async (w: World, frequency: string, filters: Record<string, unknown> = {}, contact = FAKE_EMAIL) => subscribeAndConfirm(w, { frequency, filters, contact });
  const sent = (w: World) => [...w.store.outbox.values()].flat().filter((m) => m.kind === "digest");

  it("is idempotent: a second run in the same window sends nothing", async () => {
    const w = makeWorld();
    await mk(w, "diaria");
    w.clock.advance(H);
    const list = [edital("a", "2026-01-05T12:30:00Z")];
    expect((await runDigest(digestDeps(w), list)).sent).toBe(1);
    expect((await runDigest(digestDeps(w), list)).sent).toBe(0);
    w.clock.advance(H);
    expect((await runDigest(digestDeps(w), [...list, edital("b", "2026-01-05T14:00:00Z")])).sent).toBe(0);
    expect(sent(w)).toHaveLength(1);
  });

  it("diaria: one per day at the 11:00 UTC window, weekly: Monday window, each only with what is new", async () => {
    const w = makeWorld({ startMs: Date.parse("2026-01-05T09:00:00Z") });
    await mk(w, "diaria");
    await mk(w, "semanal", {}, FAKE_EMAIL_2);
    const e1 = edital("e1", "2026-01-05T09:30:00Z");
    w.clock.ms = Date.parse("2026-01-05T11:30:00Z"); // Monday, first run after the 11:00 UTC boundary
    expect(await runDigest(digestDeps(w), [e1])).toMatchObject({ sent: 2 });
    const e2 = edital("e2", "2026-01-06T05:00:00Z");
    w.clock.ms = Date.parse("2026-01-06T06:30:00Z"); // Tuesday before 11:00: still the same daily window
    expect((await runDigest(digestDeps(w), [e1, e2])).sent).toBe(0);
    w.clock.ms = Date.parse("2026-01-06T12:30:00Z"); // Tuesday after 11:00: daily due, weekly not
    expect(await runDigest(digestDeps(w), [e1, e2])).toMatchObject({ due: 1, sent: 1 });
    const daily = sent(w).filter((m) => m.text.includes("Concurso e2"));
    expect(daily).toHaveLength(1);
    expect(daily[0]?.text).not.toContain("Concurso e1"); // e1 was already delivered
    w.clock.ms = Date.parse("2026-01-12T12:30:00Z"); // next Monday after 11:00: weekly due
    expect((await runDigest(digestDeps(w), [e1, e2])).sent).toBeGreaterThanOrEqual(1);
    expect(sent(w).some((m) => m.text.includes("Concurso e2") && m.toMasked === "c***@e***.invalid")).toBe(true);
  });

  it("cada-atualizacao sends on each 6h run that has something new, and skips empty runs without sending", async () => {
    const w = makeWorld({ startMs: Date.parse("2026-01-05T12:00:00Z") });
    await mk(w, "cada-atualizacao");
    w.clock.ms = Date.parse("2026-01-05T12:30:00Z");
    expect(await runDigest(digestDeps(w), [])).toMatchObject({ due: 1, empty: 1, sent: 0 });
    w.clock.ms = Date.parse("2026-01-05T18:30:00Z");
    expect(await runDigest(digestDeps(w), [edital("a", "2026-01-05T17:00:00Z")])).toMatchObject({ sent: 1 });
    w.clock.ms = Date.parse("2026-01-06T00:30:00Z");
    expect(await runDigest(digestDeps(w), [edital("a", "2026-01-05T17:00:00Z")])).toMatchObject({ empty: 1, sent: 0 });
  });

  it(`caps a digest at ${DIGEST_CAP} items, links to the site for the rest and does not repeat the rest next time`, async () => {
    const w = makeWorld();
    await mk(w, "cada-atualizacao");
    const list = Array.from({ length: 27 }, (_v, i) => edital(`n${String(i).padStart(2, "0")}`, `2026-01-05T${String(13 + Math.floor(i / 5)).padStart(2, "0")}:${String((i % 5) * 10).padStart(2, "0")}:00Z`));
    w.clock.advance(8 * H);
    expect((await runDigest(digestDeps(w), list)).sent).toBe(1);
    const m = sent(w)[0];
    expect((m?.text.match(/^- Concurso /gm) ?? []).length).toBe(DIGEST_CAP);
    expect(m?.subject).toBe("27 editais novos para os seus filtros");
    expect(m?.text).toContain("+ 7 no site");
    w.clock.advance(6 * H);
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 0, empty: 1 });
  });

  it("an edital ingested late with an older collection time is still delivered once (look-back + handled ids)", async () => {
    const w = makeWorld();
    await mk(w, "cada-atualizacao");
    w.clock.advance(H);
    const a = edital("a", "2026-01-05T12:30:00Z");
    await runDigest(digestDeps(w), [a]);
    w.clock.advance(6 * H);
    const late = edital("late", "2026-01-05T11:00:00Z"); // collected by headless before the last digest, ingested after
    expect(await runDigest(digestDeps(w), [a, late])).toMatchObject({ sent: 1 });
    expect(sent(w)[1]?.text).toContain("Concurso late");
    expect(sent(w)[1]?.text).not.toContain("Concurso a\n");
  });

  it("one subscriber failing does not stop the others and its state does not advance (retried next run)", async () => {
    const sender = new RecordingSender();
    const w = makeWorld({ sender });
    await mk(w, "cada-atualizacao", {}, FAKE_EMAIL);
    await mk(w, "cada-atualizacao", {}, FAKE_EMAIL_2);
    sender.calls.length = 0;
    sender.failFor.add(FAKE_EMAIL);
    w.clock.advance(H);
    const list = [edital("a", "2026-01-05T12:30:00Z")];
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 1, failed: 1 });
    expect(sender.calls.map((c) => c.to)).toEqual([FAKE_EMAIL_2]);
    const failed = [...w.store.subs.values()].find((s) => s.contact === FAKE_EMAIL);
    expect(failed?.lastWindowId).toBeUndefined();
    expect(failed?.lease).toBeUndefined();
    expect(failed?.sentIds ?? []).toEqual([]);
    sender.failFor.clear();
    w.clock.advance(6 * H);
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 1, failed: 0 });
    expect(sender.calls.map((c) => c.to)).toEqual([FAKE_EMAIL_2, FAKE_EMAIL]);
  });

  it("a concurrent run (write conflict or live lease) skips instead of sending twice", async () => {
    const sender = new RecordingSender();
    const w = makeWorld({ sender });
    await mk(w, "cada-atualizacao");
    sender.calls.length = 0;
    w.clock.advance(H);
    const id = [...w.store.subs.keys()][0] as string;
    const list = [edital("a", "2026-01-05T12:30:00Z")];
    w.store.conflictOnce.add(id);
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 0, skipped: 1 });
    expect(sender.calls).toHaveLength(0);
    // A lease held by another run for this window blocks; once it expires the subscriber is picked up again.
    const s = w.store.subs.get(id)!;
    const { windowId } = await import("../../src/core/subscription.js");
    w.store.subs.set(id, { ...s, version: s.version + 1, lease: { windowId: windowId("cada-atualizacao", w.clock.nowMs()), untilMs: w.clock.nowMs() + LEASE_MS } });
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 0, skipped: 1 });
    w.clock.advance(LEASE_MS + 1);
    expect(await runDigest(digestDeps(w), list)).toMatchObject({ sent: 1 });
  });

  it("with the default FakeSender no real message exists anywhere: only masked outbox entries", async () => {
    const w = makeWorld();
    await mk(w, "cada-atualizacao");
    w.clock.advance(H);
    await runDigest(digestDeps(w), [edital("a", "2026-01-05T12:30:00Z")]);
    expect(sent(w)).toHaveLength(1);
    expect(JSON.stringify([...w.store.outbox.values()])).not.toContain(FAKE_EMAIL);
  });
});
