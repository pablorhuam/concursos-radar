import type { Canal } from "../../src/core/subscription.js";
import { FakeSender } from "../../src/messaging/fake-sender.js";
import type { MessageSender, OutboundMessage } from "../../src/messaging/ports.js";
import { handleApi, type ApiConfig, type ApiRequest, type ApiResponse } from "../../src/subscriptions/api.js";
import type { ConfirmTokenRecord, OutboxEntry, PepperProvider, Subscriber, SubscriptionStore } from "../../src/subscriptions/ports.js";
import { SubscriptionService } from "../../src/subscriptions/service.js";

/** In-memory SubscriptionStore with the same conditional semantics as the DynamoDB adapter. */
export class MemorySubscriptionStore implements SubscriptionStore {
  readonly subs = new Map<string, Subscriber>();
  readonly contacts = new Map<string, string>();
  readonly tokens = new Map<string, ConfirmTokenRecord>();
  readonly counters = new Map<string, number>();
  readonly suppressed = new Set<string>();
  readonly outbox = new Map<string, OutboxEntry[]>();
  readonly secrets = new Map<string, string>();
  /** Fail conditional writes of this subscriber id once, to simulate a concurrent run. */
  conflictOnce = new Set<string>();

  async getSubscriber(id: string) {
    const s = this.subs.get(id);
    return s ? structuredClone(s) : null;
  }
  async putSubscriber(sub: Subscriber, expectedVersion: number | null) {
    if (this.conflictOnce.delete(sub.id)) return false;
    const cur = this.subs.get(sub.id);
    if (expectedVersion === null ? cur !== undefined : cur?.version !== expectedVersion) return false;
    this.subs.set(sub.id, structuredClone(sub));
    return true;
  }
  async deleteSubscriber(id: string) {
    this.subs.delete(id);
  }
  async scanSubscribers(cursor: string | null, limit: number) {
    const all = [...this.subs.values()].sort((a, b) => a.id.localeCompare(b.id));
    const start = cursor ? Number(cursor) : 0;
    const items = all.slice(start, start + limit).map((s) => structuredClone(s));
    return { items, next: start + limit < all.length ? String(start + limit) : null };
  }
  async claimContact(hash: string, id: string) {
    if (!this.contacts.has(hash)) this.contacts.set(hash, id);
    return this.contacts.get(hash) as string;
  }
  async findContact(hash: string) {
    return this.contacts.get(hash) ?? null;
  }
  async releaseContact(hash: string, id: string) {
    if (this.contacts.get(hash) === id) this.contacts.delete(hash);
  }
  async putConfirmToken(hash: string, rec: ConfirmTokenRecord) {
    this.tokens.set(hash, rec);
  }
  async getConfirmToken(hash: string) {
    return this.tokens.get(hash) ?? null;
  }
  async deleteConfirmToken(hash: string) {
    this.tokens.delete(hash);
  }
  async hit(scope: string, key: string, limit: number) {
    const k = `${scope}#${key}`;
    const n = this.counters.get(k) ?? 0;
    if (n >= limit) return false;
    this.counters.set(k, n + 1);
    return true;
  }
  async isSuppressed(hash: string) {
    return this.suppressed.has(hash);
  }
  async suppress(hash: string) {
    this.suppressed.add(hash);
  }
  async getOrCreateSecret(name: string, make: () => string) {
    if (!this.secrets.has(name)) this.secrets.set(name, make());
    return this.secrets.get(name) as string;
  }
  async addOutbox(id: string, entry: OutboxEntry) {
    const list = this.outbox.get(id) ?? [];
    if (!list.some((e) => e.id === entry.id)) list.push(entry);
    this.outbox.set(id, list);
  }
  async listOutbox(id: string) {
    return [...(this.outbox.get(id) ?? [])];
  }
  /** Everything stored, as one string, to assert what is (not) at rest. */
  dump(): string {
    return JSON.stringify([...this.subs.values(), [...this.contacts], [...this.tokens], [...this.suppressed], [...this.outbox]]);
  }
}

export const PEPPER: PepperProvider = { get: async () => "test-pepper-0123456789abcdef0123456789abcdef" };

export class TestClock {
  constructor(public ms: number) {}
  nowMs() {
    return this.ms;
  }
  advance(ms: number) {
    this.ms += ms;
  }
}

/** Sender that records every call and can be made to fail for chosen recipients. */
export class RecordingSender implements MessageSender {
  readonly calls: { channel: Canal; to: string; message: OutboundMessage }[] = [];
  failFor = new Set<string>();
  async send(channel: Canal, to: string, message: OutboundMessage) {
    if (this.failFor.has(to)) throw new Error("boom: provider down for " + to);
    this.calls.push({ channel, to, message });
    return { id: `rec-${this.calls.length}` };
  }
}

export const SITE = "https://site.example.invalid";
export const ORIGIN_SECRET = "origin-secret-for-tests";
// Obviously fake contacts only. The .invalid TLD never resolves; +55 11 90000-xxxx style numbers are placeholders.
export const FAKE_EMAIL = "fulano.teste@exemplo.invalid";
export const FAKE_EMAIL_2 = "ciclano.teste@exemplo.invalid";
export const FAKE_PHONE = "+5511900000001";

export function makeWorld(opts: { sandbox?: boolean; sendingEnabled?: boolean; sender?: MessageSender; startMs?: number } = {}) {
  const store = new MemorySubscriptionStore();
  const clock = new TestClock(opts.startMs ?? Date.parse("2026-01-05T12:00:00Z"));
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  const log = (message: string, fields?: Record<string, unknown>) => void logs.push({ message, ...(fields ? { fields } : {}) });
  const sender = opts.sender ?? new FakeSender(store, () => clock.nowMs());
  const sandbox = opts.sandbox ?? true;
  const service = new SubscriptionService({ store, sender, pepper: PEPPER, clock, siteBaseUrl: async () => SITE, sandbox, log });
  const cfg: ApiConfig = { sandbox, sendingEnabled: opts.sendingEnabled ?? false, originVerify: ORIGIN_SECRET, siteBaseUrl: async () => SITE };
  const call = (method: string, path: string, body?: unknown, extra: { query?: Record<string, string>; headers?: Record<string, string>; rawBody?: string } = {}): Promise<ApiResponse> => {
    const req: ApiRequest = {
      method,
      path,
      query: extra.query ?? {},
      headers: { "x-origin-verify": ORIGIN_SECRET, "content-type": "application/json", "cloudfront-viewer-address": "203.0.113.7:4444", ...(extra.headers ?? {}) },
      body: extra.rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
      sourceIp: "198.51.100.1",
    };
    return handleApi(req, service, cfg, log);
  };
  return { store, clock, logs, log, sender, service, cfg, call };
}

export const signupBody = (over: Record<string, unknown> = {}) => ({
  channel: "email",
  contact: FAKE_EMAIL,
  frequency: "diaria",
  filters: { carreiras: ["administrativa"], uf: "SP" },
  consent: true,
  consentTextVersion: "2026-01",
  ...over,
});
