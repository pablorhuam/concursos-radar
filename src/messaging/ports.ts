import type { Canal } from "../core/subscription.js";

export interface OutboundMessage {
  kind: "confirmacao" | "digest";
  subscriberId: string;
  /** Same key for the same logical message: a retry never produces a second delivery (fake) or is reported as a duplicate. */
  idempotencyKey: string;
  subject: string;
  /** Plain text body for e-mail and for the fake outbox. Always contains the unsubscribe and manage links. */
  text: string;
  /** Page link where a person cancels with one click (the page POSTs to the API). */
  unsubscribeUrl: string;
  /** API endpoint for RFC 8058 one-click unsubscribe (POST). Used in the List-Unsubscribe header. */
  oneClickUnsubscribeUrl: string;
  manageUrl: string;
  /** Single-line variables for the approved WhatsApp template (no newlines allowed there). */
  whatsappParams: string[];
}

export interface MessageSender {
  send(channel: Canal, to: string, message: OutboundMessage): Promise<{ id: string }>;
}
