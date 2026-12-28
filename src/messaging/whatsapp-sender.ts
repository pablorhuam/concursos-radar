import type { Canal } from "../core/subscription.js";
import type { MessageSender, OutboundMessage } from "./ports.js";

export interface WhatsAppConfig {
  phoneNumberId: string;
  /** Access token. Read from SSM by the caller; never logged. */
  token: string;
  /** Approved template names (approval is the owner's step in Meta Business). */
  templateConfirm: string;
  templateDigest: string;
  language: string;
  graphVersion: string;
}

/**
 * Real WhatsApp Business Cloud API adapter. Business-initiated messages must be approved templates, so the body
 * variables come from `whatsappParams`. Only constructed by createSender when SENDING_ENABLED=true.
 */
export class WhatsAppCloudSender implements MessageSender {
  constructor(
    private readonly cfg: WhatsAppConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(channel: Canal, to: string, m: OutboundMessage): Promise<{ id: string }> {
    if (channel !== "whatsapp") throw new Error("WhatsAppCloudSender only sends WhatsApp");
    const res = await this.fetchImpl(`https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: to.replace(/^\+/, ""),
        type: "template",
        template: {
          name: m.kind === "confirmacao" ? this.cfg.templateConfirm : this.cfg.templateDigest,
          language: { code: this.cfg.language },
          components: [{ type: "body", parameters: m.whatsappParams.map((text) => ({ type: "text", text })) }],
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`whatsapp send failed: HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as { messages?: { id?: string }[] } | null;
    return { id: body?.messages?.[0]?.id ?? m.idempotencyKey };
  }
}
