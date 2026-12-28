import { SendEmailCommand, type SESv2Client } from "@aws-sdk/client-sesv2";
import type { Canal } from "../core/subscription.js";
import type { MessageSender, OutboundMessage } from "./ports.js";

/**
 * Real e-mail adapter (Amazon SES v2). Only constructed by createSender when SENDING_ENABLED=true. Every message carries
 * List-Unsubscribe and List-Unsubscribe-Post (RFC 8058) so mailbox providers show a one-click unsubscribe.
 */
export class SesEmailSender implements MessageSender {
  constructor(
    private readonly client: Pick<SESv2Client, "send">,
    private readonly from: string,
    private readonly configurationSet?: string,
  ) {}

  async send(channel: Canal, to: string, m: OutboundMessage): Promise<{ id: string }> {
    if (channel !== "email") throw new Error("SesEmailSender only sends e-mail");
    const out = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: [to] },
        ...(this.configurationSet ? { ConfigurationSetName: this.configurationSet } : {}),
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: "UTF-8" },
            Body: { Text: { Data: m.text, Charset: "UTF-8" } },
            Headers: [
              { Name: "List-Unsubscribe", Value: `<${m.oneClickUnsubscribeUrl}>` },
              { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
            ],
          },
        },
      }),
    );
    return { id: out.MessageId ?? m.idempotencyKey };
  }
}
