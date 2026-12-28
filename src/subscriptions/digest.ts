import { CONFIRM_TTL_MS, digestKey, isDue, maskContact, selectForDigest, SENT_IDS_MAX, windowId } from "../core/subscription.js";
import type { Edital } from "../core/types.js";
import type { MessageSender } from "../messaging/ports.js";
import { digestMessage } from "../messaging/templates.js";
import type { Clock, PepperProvider, Subscriber, SubscriptionStore } from "./ports.js";
import { manageToken } from "./tokens.js";

export interface DigestDeps {
  store: SubscriptionStore;
  sender: MessageSender;
  pepper: PepperProvider;
  clock: Clock;
  siteBaseUrl: () => Promise<string>;
  log: (message: string, fields?: Record<string, unknown>) => void;
}

export interface DigestSummary {
  scanned: number;
  due: number;
  sent: number;
  /** Due, but nothing new for the filters: the window is closed without a message. */
  empty: number;
  failed: number;
  /** Another run holds the lease, or a concurrent write won. */
  skipped: number;
  expiredPending: number;
}

/** A lease protects one send from a concurrent run. It expires so a crashed run cannot block a subscriber for long. */
export const LEASE_MS = 10 * 60_000;
const PAGE = 100;

async function write(store: SubscriptionStore, sub: Subscriber, change: Partial<Subscriber>, drop: (keyof Subscriber)[] = []): Promise<Subscriber | null> {
  const next: Subscriber = { ...sub, ...change, version: sub.version + 1 };
  for (const k of drop) delete next[k];
  return (await store.putSubscriber(next, sub.version)) ? next : null;
}

/**
 * One digest pass over every subscriber. Safe to run twice in the same window and to retry after a crash:
 * - a subscriber is handled at most once per window (lastWindowId) and only after a lease is won (conditional write);
 * - lastSentAt advances only after a successful send, so a failure never loses editais;
 * - one subscriber failing never stops the others.
 * Logs carry counts, ids and masked contacts only.
 */
export async function runDigest(deps: DigestDeps, editais: Edital[]): Promise<DigestSummary> {
  const { store } = deps;
  const now = deps.clock.nowMs();
  const nowIso = new Date(now).toISOString();
  const pepper = await deps.pepper.get();
  const site = await deps.siteBaseUrl();
  const s: DigestSummary = { scanned: 0, due: 0, sent: 0, empty: 0, failed: 0, skipped: 0, expiredPending: 0 };

  let cursor: string | null = null;
  do {
    const page = await store.scanSubscribers(cursor, PAGE);
    cursor = page.next;
    for (const sub of page.items) {
      s.scanned++;
      try {
        if (sub.status === "pendente") {
          if (now - Date.parse(sub.createdAt) >= CONFIRM_TTL_MS) {
            await store.deleteSubscriber(sub.id);
            await store.releaseContact(sub.contactHash, sub.id);
            if (sub.confirmTokenHash) await store.deleteConfirmToken(sub.confirmTokenHash);
            s.expiredPending++;
          }
          continue;
        }
        if (sub.status !== "ativo" || !sub.contact) continue;
        if (!isDue(sub.frequency, sub.lastWindowId, now)) continue;
        s.due++;
        const w = windowId(sub.frequency, now);
        if (sub.lease && sub.lease.windowId === w && sub.lease.untilMs > now) {
          s.skipped++;
          continue;
        }
        const sel = selectForDigest(editais, sub.filters, sub.lastSentAt ?? sub.confirmedAt ?? sub.createdAt, sub.sentIds);
        if (sel.total === 0) {
          if (await write(store, sub, { lastWindowId: w }, ["lease"])) s.empty++;
          else s.skipped++;
          continue;
        }
        const leased = await write(store, sub, { lease: { windowId: w, untilMs: now + LEASE_MS } });
        if (!leased) {
          s.skipped++;
          continue;
        }
        try {
          const msg = digestMessage(sub.id, digestKey(sub.id, sub.frequency, now), { siteBaseUrl: site, manageToken: manageToken(pepper, sub.id, sub.tokenVersion) }, sel.items, sel.total);
          await deps.sender.send(sub.channel, sub.contact, msg);
        } catch (err) {
          await write(store, leased, {}, ["lease"]);
          s.failed++;
          deps.log("digest send failed", { subscriberId: sub.id, contact: maskContact(sub.contact), error: err instanceof Error ? err.name : "error" });
          continue;
        }
        if (!(await write(store, leased, { lastSentAt: nowIso, lastWindowId: w, sentIds: [...(sub.sentIds ?? []), ...sel.matchedIds].slice(-SENT_IDS_MAX) }, ["lease"]))) {
          deps.log("digest sent but state not committed", { subscriberId: sub.id });
        }
        s.sent++;
      } catch (err) {
        s.failed++;
        deps.log("digest subscriber failed", { subscriberId: sub.id, error: err instanceof Error ? err.name : "error" });
      }
    }
  } while (cursor);
  deps.log("digest finished", { ...s });
  return s;
}
