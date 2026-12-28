import type { Filters } from "../core/filters.js";
import { CONFIRM_TTL_MS, CONSENT_TEXT_VERSION, maskContact, normalizeContact, type Canal, type Frequencia } from "../core/subscription.js";
import type { PublicSubscription } from "../core/subscription-api.js";
import type { MessageSender } from "../messaging/ports.js";
import { confirmationMessage } from "../messaging/templates.js";
import type { Clock, OutboxEntry, PepperProvider, Subscriber, SubscriptionStore } from "./ports.js";
import { hmacHex, manageToken, manageTokenId, randomId, randomToken, sha256Hex, verifyManageToken } from "./tokens.js";

export const LIMITS = {
  /** Signups per client IP per hour. */
  signupsPerIpHour: 5,
  /** Signups per hour across everyone: bounds the cost of a distributed flood (pending items expire in 48h). */
  signupsGlobalHour: 500,
  /** Confirmation messages per contact per day (new signups and resends together). */
  confirmationsPerContactDay: 3,
  /** Retention of a cancelled profile (contact is cleared at once; the profile only serves repeated unsubscribe calls). */
  cancelledRetentionDays: 30,
  /** Unconfirmed profile retention (code treats it as expired after 48h; the table TTL removes it later). */
  pendingTtlSeconds: 72 * 3600,
} as const;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface ServiceDeps {
  store: SubscriptionStore;
  sender: MessageSender;
  pepper: PepperProvider;
  clock: Clock;
  /** Base URL of the site (https://host), resolved lazily because it comes from SSM. */
  siteBaseUrl: () => Promise<string>;
  /** Sandbox: tokens are returned to the caller and the fake outbox is readable. */
  sandbox: boolean;
  /** Log lines carry only ids, masked contacts and counts. */
  log: (message: string, fields?: Record<string, unknown>) => void;
}

export type SubscribeResult =
  | { kind: "ok"; confirmToken?: string; manageToken?: string }
  | { kind: "rate_limited" }
  | { kind: "send_failed" };

export interface SignupInput {
  channel: Canal;
  contact: string;
  frequency: Frequencia;
  filters: Filters;
  consentTextVersion: string;
}

export interface ManageUpdate {
  frequency?: Frequencia;
  filters?: Filters;
  channel?: Canal;
  contact?: string;
  resendConfirmation?: true;
}

export type ManageResult =
  | { kind: "ok"; subscription: PublicSubscription; confirmationSent?: boolean; confirmToken?: string }
  | { kind: "invalid" }
  | { kind: "bad_request" }
  | { kind: "send_failed" };

function publicView(sub: Subscriber): PublicSubscription {
  return {
    status: sub.status,
    ...(sub.contact ? { channel: sub.channel, contactMasked: maskContact(sub.contact) } : {}),
    frequency: sub.frequency,
    filters: sub.filters,
    ...(sub.pending ? { pending: { channel: sub.pending.channel, contactMasked: maskContact(sub.pending.contact) } } : {}),
  };
}

export class SubscriptionService {
  constructor(private readonly d: ServiceDeps) {}

  private nowIso(): string {
    return new Date(this.d.clock.nowMs()).toISOString();
  }

  /** Optimistic write: re-reads on conflict and re-applies `change`. Returns the stored subscriber or null when gone. */
  private async update(id: string, change: (s: Subscriber) => Subscriber | null): Promise<Subscriber | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const cur = await this.d.store.getSubscriber(id);
      if (!cur) return null;
      const next = change({ ...cur });
      if (!next) return cur;
      const stored = { ...next, version: cur.version + 1 };
      if (await this.d.store.putSubscriber(stored, cur.version)) return stored;
    }
    throw new Error("subscriber update kept conflicting");
  }

  /** Public signup. The caller gets the same answer whether the contact is new, pending, active or suppressed. */
  async subscribe(input: SignupInput, clientIp: string): Promise<SubscribeResult> {
    const now = this.d.clock.nowMs();
    const pepper = await this.d.pepper.get();
    const hourKey = Math.floor(now / HOUR_MS);
    const ipKey = `${hmacHex(pepper, "ip", clientIp).slice(0, 32)}:${hourKey}`;
    if (!(await this.d.store.hit("ip", ipKey, LIMITS.signupsPerIpHour, 2 * 3600))) return { kind: "rate_limited" };
    if (!(await this.d.store.hit("global", String(hourKey), LIMITS.signupsGlobalHour, 2 * 3600))) return { kind: "rate_limited" };

    const contactHash = hmacHex(pepper, "contact", input.contact);
    const masked = maskContact(input.contact);
    if (await this.d.store.isSuppressed(contactHash)) {
      this.d.log("subscribe ignored: suppressed", { contact: masked });
      return { kind: "ok" };
    }

    let sub: Subscriber | null = null;
    const existingId = await this.d.store.findContact(contactHash);
    if (existingId) {
      const existing = await this.d.store.getSubscriber(existingId);
      if (existing && existing.status === "ativo") return { kind: "ok" };
      if (existing && existing.status === "pendente" && now - Date.parse(existing.createdAt) < CONFIRM_TTL_MS) sub = existing;
      else {
        // Expired or dangling record: drop it and start over with this signup.
        if (existing) await this.d.store.deleteSubscriber(existing.id);
        await this.d.store.releaseContact(contactHash, existingId);
      }
    }
    if (!sub) {
      const id = randomId();
      if ((await this.d.store.claimContact(contactHash, id)) !== id) return { kind: "ok" };
      sub = {
        id,
        version: 1,
        status: "pendente",
        channel: input.channel,
        contact: input.contact,
        contactHash,
        frequency: input.frequency,
        filters: input.filters,
        consentAt: this.nowIso(),
        consentTextVersion: input.consentTextVersion || CONSENT_TEXT_VERSION,
        createdAt: this.nowIso(),
        tokenVersion: 0,
        ttl: Math.floor(now / 1000) + LIMITS.pendingTtlSeconds,
      };
      await this.d.store.putSubscriber(sub, null);
      this.d.log("subscription created", { subscriberId: sub.id, contact: masked, channel: sub.channel });
    }

    if (!(await this.d.store.hit("contact", `${contactHash}:${Math.floor(now / DAY_MS)}`, LIMITS.confirmationsPerContactDay, 2 * 86_400))) {
      return { kind: "ok" };
    }
    const issued = await this.issueConfirmation(sub, { channel: sub.channel, contact: sub.contact ?? input.contact }, pepper);
    if (!issued) return { kind: "send_failed" };
    return {
      kind: "ok",
      ...(this.d.sandbox ? { confirmToken: issued, manageToken: manageToken(pepper, sub.id, sub.tokenVersion) } : {}),
    };
  }

  /** Stores a fresh confirmation token (hashed, 48h) and sends the double opt-in message. Returns the raw token, or null if sending failed. */
  private async issueConfirmation(sub: Subscriber, to: { channel: Canal; contact: string }, pepper: string): Promise<string | null> {
    const now = this.d.clock.nowMs();
    const token = randomToken();
    const hash = sha256Hex(token);
    await this.d.store.putConfirmToken(hash, { subscriberId: sub.id, expiresAtMs: now + CONFIRM_TTL_MS }, Math.floor(CONFIRM_TTL_MS / 1000) + 3600);
    const old = sub.confirmTokenHash;
    const stored = await this.update(sub.id, (s) => ({ ...s, confirmTokenHash: hash }));
    if (old && old !== hash) await this.d.store.deleteConfirmToken(old);
    if (!stored) return null;
    try {
      const site = await this.d.siteBaseUrl();
      const msg = confirmationMessage(sub.id, `${sub.id}:confirm:${hash.slice(0, 16)}`, { siteBaseUrl: site, manageToken: manageToken(pepper, sub.id, stored.tokenVersion) }, token);
      await this.d.sender.send(to.channel, to.contact, msg);
      return token;
    } catch (err) {
      this.d.log("confirmation send failed", { subscriberId: sub.id, contact: maskContact(to.contact), error: err instanceof Error ? err.name : "error" });
      return null;
    }
  }

  async confirm(token: string): Promise<{ kind: "ok"; manageToken: string } | { kind: "invalid" }> {
    const pepper = await this.d.pepper.get();
    const hash = sha256Hex(token);
    const rec = await this.d.store.getConfirmToken(hash);
    if (!rec) return { kind: "invalid" };
    if (rec.expiresAtMs <= this.d.clock.nowMs()) {
      await this.d.store.deleteConfirmToken(hash);
      return { kind: "invalid" };
    }
    const sub = await this.d.store.getSubscriber(rec.subscriberId);
    if (!sub || sub.confirmTokenHash !== hash || sub.status === "cancelado") return { kind: "invalid" };
    const nowIso = this.nowIso();

    if (sub.pending) {
      const p = sub.pending;
      if ((await this.d.store.claimContact(p.contactHash, sub.id)) !== sub.id) return { kind: "invalid" };
      const stored = await this.update(sub.id, (s) => {
        const { pending: _pending, confirmTokenHash: _hash, ...rest } = s;
        void _pending;
        void _hash;
        return { ...rest, channel: p.channel, contact: p.contact, contactHash: p.contactHash, tokenVersion: s.tokenVersion + 1 };
      });
      if (!stored) return { kind: "invalid" };
      if (sub.contactHash !== p.contactHash) await this.d.store.releaseContact(sub.contactHash, sub.id);
      await this.d.store.deleteConfirmToken(hash);
      this.d.log("contact change confirmed", { subscriberId: sub.id, contact: maskContact(p.contact) });
      return { kind: "ok", manageToken: manageToken(pepper, sub.id, stored.tokenVersion) };
    }

    if (sub.status !== "pendente") return { kind: "invalid" };
    const stored = await this.update(sub.id, (s) => {
      const { ttl: _ttl, confirmTokenHash: _hash, ...rest } = s;
      void _ttl;
      void _hash;
      return { ...rest, status: "ativo", confirmedAt: nowIso, lastSentAt: nowIso };
    });
    if (!stored) return { kind: "invalid" };
    await this.d.store.deleteConfirmToken(hash);
    this.d.log("subscription confirmed", { subscriberId: sub.id, contact: sub.contact ? maskContact(sub.contact) : undefined });
    return { kind: "ok", manageToken: manageToken(pepper, sub.id, stored.tokenVersion) };
  }

  /** Subscriber for a manage token, or null. Wrong shape, unknown id and wrong mac all look the same. */
  private async authenticate(token: string): Promise<Subscriber | null> {
    const id = manageTokenId(token);
    if (!id) return null;
    const sub = await this.d.store.getSubscriber(id);
    if (!sub) return null;
    const pepper = await this.d.pepper.get();
    return verifyManageToken(pepper, token, sub.id, sub.tokenVersion) ? sub : null;
  }

  async getManage(token: string): Promise<ManageResult> {
    const sub = await this.authenticate(token);
    return sub ? { kind: "ok", subscription: publicView(sub) } : { kind: "invalid" };
  }

  async updateManage(token: string, u: ManageUpdate): Promise<ManageResult> {
    const sub = await this.authenticate(token);
    if (!sub || sub.status === "cancelado") return { kind: "invalid" };
    const wantsContact = u.channel !== undefined || u.contact !== undefined;
    let target: { channel: Canal; contact: string } | null = null;
    if (wantsContact) {
      if (sub.status !== "ativo" || u.contact === undefined) return { kind: "bad_request" };
      const channel = u.channel ?? sub.channel;
      const contact = normalizeContact(channel, u.contact);
      if (contact === null) return { kind: "bad_request" };
      if (!(channel === sub.channel && contact === sub.contact)) target = { channel, contact };
    }
    if (u.resendConfirmation && sub.status !== "pendente") return { kind: "bad_request" };

    const stored = await this.update(sub.id, (s) => ({
      ...s,
      ...(u.frequency ? { frequency: u.frequency } : {}),
      ...(u.filters ? { filters: u.filters } : {}),
    }));
    if (!stored) return { kind: "invalid" };

    let confirmationSent: boolean | undefined;
    let confirmToken: string | undefined;
    const pepper = await this.d.pepper.get();
    const now = this.d.clock.nowMs();
    const canSend = async (hash: string) => this.d.store.hit("contact", `${hash}:${Math.floor(now / DAY_MS)}`, LIMITS.confirmationsPerContactDay, 2 * 86_400);

    if (target) {
      const hash = hmacHex(pepper, "contact", target.contact);
      confirmationSent = true; // same answer even when the contact is taken, suppressed or rate limited
      const taken = (await this.d.store.findContact(hash)) !== null || (await this.d.store.isSuppressed(hash));
      if (!taken && (await canSend(hash))) {
        const withPending = await this.update(sub.id, (s) => ({ ...s, pending: { channel: target.channel, contact: target.contact, contactHash: hash } }));
        if (!withPending) return { kind: "invalid" };
        const issued = await this.issueConfirmation(withPending, target, pepper);
        if (!issued) return { kind: "send_failed" };
        if (this.d.sandbox) confirmToken = issued;
      }
    } else if (u.resendConfirmation && sub.contact) {
      confirmationSent = true;
      if (await canSend(sub.contactHash)) {
        const issued = await this.issueConfirmation(stored, { channel: stored.channel, contact: sub.contact }, pepper);
        if (!issued) return { kind: "send_failed" };
        if (this.d.sandbox) confirmToken = issued;
      }
    }
    const fresh = (await this.d.store.getSubscriber(sub.id)) ?? stored;
    return {
      kind: "ok",
      subscription: publicView(fresh),
      ...(confirmationSent ? { confirmationSent } : {}),
      ...(confirmToken ? { confirmToken } : {}),
    };
  }

  /**
   * One step, idempotent. The contact is removed right away (the 30 day retention is the upper bound), a keyed hash
   * stays as suppression so the address is never messaged again, and the profile lingers 30 days only so repeated
   * calls keep answering ok. A well-formed token for an unknown (already purged) subscriber also answers ok.
   */
  async unsubscribe(token: string): Promise<{ kind: "ok" } | { kind: "invalid" }> {
    const id = manageTokenId(token);
    if (!id) return { kind: "invalid" };
    const sub = await this.d.store.getSubscriber(id);
    if (!sub) return { kind: "ok" };
    const pepper = await this.d.pepper.get();
    if (!verifyManageToken(pepper, token, sub.id, sub.tokenVersion)) return { kind: "invalid" };
    if (sub.status === "cancelado") return { kind: "ok" };
    await this.d.store.suppress(sub.contactHash);
    if (sub.pending) await this.d.store.suppress(sub.pending.contactHash);
    if (sub.confirmTokenHash) await this.d.store.deleteConfirmToken(sub.confirmTokenHash);
    const nowIso = this.nowIso();
    await this.update(sub.id, (s) => {
      if (s.status === "cancelado") return null;
      const { contact: _c, pending: _p, confirmTokenHash: _h, lease: _l, ...rest } = s;
      void _c;
      void _p;
      void _h;
      void _l;
      return { ...rest, status: "cancelado", cancelledAt: nowIso, ttl: Math.floor(this.d.clock.nowMs() / 1000) + LIMITS.cancelledRetentionDays * 86_400 };
    });
    await this.d.store.releaseContact(sub.contactHash, sub.id);
    this.d.log("unsubscribed", { subscriberId: sub.id });
    return { kind: "ok" };
  }

  /** Sandbox only (the API enforces that). Messages the fake provider "sent" to this subscriber, newest first. */
  async outbox(token: string): Promise<OutboxEntry[] | null> {
    const sub = await this.authenticate(token);
    if (!sub) return null;
    return (await this.d.store.listOutbox(sub.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }
}
