import type { Canal } from "../core/subscription.js";
import { maskContact } from "../core/subscription.js";
import type { SubscriptionStore } from "../subscriptions/ports.js";
import type { MessageSender, OutboundMessage } from "./ports.js";
import { sha256Hex } from "../subscriptions/tokens.js";

export const OUTBOX_TTL_SECONDS = 7 * 86_400;

/**
 * Default sender in every stage. Nothing leaves the process: the message is written to the outbox with the
 * contact masked, kept 7 days, readable only in sandbox mode.
 */
export class FakeSender implements MessageSender {
  constructor(
    private readonly store: Pick<SubscriptionStore, "addOutbox">,
    private readonly now: () => number = Date.now,
  ) {}

  async send(channel: Canal, to: string, m: OutboundMessage): Promise<{ id: string }> {
    const id = sha256Hex(m.idempotencyKey).slice(0, 24);
    await this.store.addOutbox(
      m.subscriberId,
      { id, kind: m.kind, channel, toMasked: maskContact(to), subject: channel === "email" ? m.subject : undefined, text: m.text, createdAt: new Date(this.now()).toISOString() },
      OUTBOX_TTL_SECONDS,
    );
    return { id };
  }
}
