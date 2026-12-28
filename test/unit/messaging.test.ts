import { mockClient } from "aws-sdk-client-mock";
import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSender, sendingEnabled } from "../../src/messaging/factory.js";
import { FakeSender } from "../../src/messaging/fake-sender.js";
import type { OutboundMessage } from "../../src/messaging/ports.js";
import { SesEmailSender } from "../../src/messaging/ses-sender.js";
import { confirmationMessage, digestMessage } from "../../src/messaging/templates.js";
import { WhatsAppCloudSender } from "../../src/messaging/whatsapp-sender.js";
import { MemorySubscriptionStore, FAKE_EMAIL, FAKE_PHONE, SITE } from "../helpers/subscription-fakes.js";
import { makeEdital } from "./helpers.js";

const msg = (over: Partial<OutboundMessage> = {}): OutboundMessage =>
  ({ ...confirmationMessage("sub1", "sub1:k", { siteBaseUrl: SITE, manageToken: "M".repeat(22) + "." + "N".repeat(43) }, "C".repeat(43)), ...over });

describe("templates (pt-BR)", () => {
  it("confirmation: link with 48h validity, opt-out sentence, manage and unsubscribe links, one-click API url", () => {
    const m = confirmationMessage("s", "k", { siteBaseUrl: SITE + "/", manageToken: "tok.en" }, "CONF");
    expect(m.text).toContain(`${SITE}/#/assinatura/confirmar/CONF`);
    expect(m.text).toContain("48 horas");
    expect(m.text).toContain(`${SITE}/#/assinatura/gerenciar/tok.en`);
    expect(m.text).toContain(`${SITE}/#/assinatura/cancelar/tok.en`);
    expect(m.oneClickUnsubscribeUrl).toBe(`${SITE}/api/unsubscribe?token=tok.en`);
    expect(m.whatsappParams).toEqual([`${SITE}/#/assinatura/confirmar/CONF`]);
  });
  it("digest: every item with its official link, 'ver mais' when truncated, manage and unsubscribe always present", () => {
    const items = [makeEdital({ id: "a", titulo: "Concurso A", inscricoesAte: "2026-02-10" }), makeEdital({ id: "b", titulo: "Concurso B" })];
    const m = digestMessage("s", "k", { siteBaseUrl: SITE, manageToken: "t.k" }, items, 25);
    expect(m.subject).toBe("25 editais novos para os seus filtros");
    expect(m.text).toContain("Concurso A (Prefeitura de Exemplo/SP) | inscrições até 10/02");
    expect(m.text).toContain("https://www.gov.br/exemplo/edital-1");
    expect(m.text).toContain("+ 23 no site");
    expect(m.text).toContain("Cancelar com um clique");
    expect(m.text).toContain("Gerenciar assinatura");
    for (const p of m.whatsappParams) expect(p).not.toMatch(/\n/);
    expect(digestMessage("s", "k", { siteBaseUrl: SITE, manageToken: "t.k" }, items.slice(0, 1), 1).subject).toBe("1 edital novo para os seus filtros");
  });
});

describe("FakeSender", () => {
  it("writes to the outbox with the contact masked, never calls the network, and is idempotent by key", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const store = new MemorySubscriptionStore();
    const s = new FakeSender(store, () => Date.parse("2026-01-05T12:00:00Z"));
    const a = await s.send("email", FAKE_EMAIL, msg());
    const b = await s.send("email", FAKE_EMAIL, msg());
    expect(a.id).toBe(b.id);
    const list = await store.listOutbox("sub1");
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(FAKE_EMAIL);
    expect(list[0]?.toMasked).toBe("f***@e***.invalid");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("SendingEnabled flag and the factory", () => {
  afterEach(() => vi.restoreAllMocks());
  const full = {
    EMAIL_FROM: "radar@exemplo.invalid",
    WHATSAPP_TOKEN_PARAM: "/x/whatsapp-token",
    WHATSAPP_PHONE_NUMBER_ID: "000000000000001",
    WHATSAPP_TEMPLATE_CONFIRM: "confirmacao_teste",
    WHATSAPP_TEMPLATE_DIGEST: "resumo_teste",
  };

  it("only the literal string true turns sending on", () => {
    expect(sendingEnabled({})).toBe(false);
    for (const v of ["false", "", "1", "TRUE", "yes", " true"]) expect(sendingEnabled({ SENDING_ENABLED: v })).toBe(false);
    expect(sendingEnabled({ SENDING_ENABLED: "true" })).toBe(true);
  });

  it("with the flag off (unset or false) it returns the FakeSender and never touches SES, SSM or fetch", async () => {
    const ses = mockClient(SESv2Client);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const secrets = { getSecret: vi.fn() };
    for (const env of [{}, { SENDING_ENABLED: "false" }, { SENDING_ENABLED: "0", ...full }]) {
      const store = new MemorySubscriptionStore();
      const sender = await createSender(env, { store, secrets, sesClient: new SESv2Client({}) });
      expect(sender).toBeInstanceOf(FakeSender);
      await sender.send("email", FAKE_EMAIL, msg());
      await sender.send("whatsapp", FAKE_PHONE, msg());
      expect(store.outbox.get("sub1")?.length).toBe(1); // same idempotency key for both
    }
    expect(secrets.getSecret).not.toHaveBeenCalled();
    expect(ses.commandCalls(SendEmailCommand)).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    ses.restore();
  });

  it("with the flag on it fails at start-up when a parameter is missing, instead of dropping messages", async () => {
    const store = new MemorySubscriptionStore();
    await expect(createSender({ SENDING_ENABLED: "true" }, { store, secrets: { getSecret: async () => "tok" } })).rejects.toThrow(/EMAIL_FROM/);
    await expect(createSender({ SENDING_ENABLED: "true", ...full }, { store, secrets: { getSecret: async () => null } })).rejects.toThrow(/empty or missing/);
  });

  it("with the flag on (mocked clients only) routes e-mail to SES and WhatsApp to the Graph API", async () => {
    const ses = mockClient(SESv2Client);
    ses.on(SendEmailCommand).resolves({ MessageId: "ses-1" });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 }));
    const store = new MemorySubscriptionStore();
    const sender = await createSender(
      { SENDING_ENABLED: "true", ...full },
      { store, secrets: { getSecret: async () => "fake-token-value" }, sesClient: new SESv2Client({}), fetchImpl: fetchMock as unknown as typeof fetch },
    );
    expect(sender).not.toBeInstanceOf(FakeSender);
    expect((await sender.send("email", FAKE_EMAIL, msg())).id).toBe("ses-1");
    expect((await sender.send("whatsapp", FAKE_PHONE, msg())).id).toBe("wamid.1");
    ses.restore();
  });
});

describe("SesEmailSender (mocked SES)", () => {
  it("sends text with List-Unsubscribe and List-Unsubscribe-Post headers and refuses other channels", async () => {
    const ses = mockClient(SESv2Client);
    ses.on(SendEmailCommand).resolves({ MessageId: "m1" });
    const s = new SesEmailSender(new SESv2Client({}), "radar@exemplo.invalid", "cfg-set");
    const m = msg();
    expect((await s.send("email", FAKE_EMAIL, m)).id).toBe("m1");
    const input = ses.commandCalls(SendEmailCommand)[0]?.args[0].input;
    expect(input?.Destination?.ToAddresses).toEqual([FAKE_EMAIL]);
    expect(input?.ConfigurationSetName).toBe("cfg-set");
    expect(input?.Content?.Simple?.Headers).toEqual([
      { Name: "List-Unsubscribe", Value: `<${m.oneClickUnsubscribeUrl}>` },
      { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
    ]);
    expect(input?.Content?.Simple?.Body?.Text?.Data).toBe(m.text);
    await expect(s.send("whatsapp", FAKE_PHONE, m)).rejects.toThrow();
    ses.restore();
  });
});

describe("WhatsAppCloudSender (mocked fetch)", () => {
  const cfg = { phoneNumberId: "000000000000001", token: "fake-token-value", templateConfirm: "confirmacao_teste", templateDigest: "resumo_teste", language: "pt_BR", graphVersion: "v21.0" };

  it("posts an approved template with the right name per kind, number without +, bearer token", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messages: [{ id: "wamid.9" }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = new WhatsAppCloudSender(cfg, f);
    await s.send("whatsapp", FAKE_PHONE, msg());
    await s.send("whatsapp", FAKE_PHONE, digestMessage("s", "k2", { siteBaseUrl: SITE, manageToken: "t.k" }, [makeEdital()], 1));
    expect(calls[0]?.url).toBe("https://graph.facebook.com/v21.0/000000000000001/messages");
    const first = JSON.parse(String(calls[0]?.init.body));
    expect(first).toMatchObject({ messaging_product: "whatsapp", to: "5511900000001", type: "template", template: { name: "confirmacao_teste", language: { code: "pt_BR" } } });
    expect(JSON.parse(String(calls[1]?.init.body)).template.name).toBe("resumo_teste");
    expect((calls[0]?.init.headers as Record<string, string>)["authorization"]).toBe("Bearer fake-token-value");
  });
  it("throws without leaking the token or the number when the API refuses", async () => {
    const s = new WhatsAppCloudSender(cfg, (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch);
    const err = await s.send("whatsapp", FAKE_PHONE, msg()).catch((e: Error) => e);
    expect((err as Error).message).toBe("whatsapp send failed: HTTP 400");
    expect((err as Error).message).not.toContain("fake-token-value");
    await expect(s.send("email", FAKE_EMAIL, msg())).rejects.toThrow();
  });
});
