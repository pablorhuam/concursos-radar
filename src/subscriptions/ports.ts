import type { Filters } from "../core/filters.js";
import type { Canal, Frequencia } from "../core/subscription.js";

export type SubscriberStatus = "pendente" | "ativo" | "cancelado";

export interface PendingContact {
  channel: Canal;
  contact: string;
  contactHash: string;
}

export interface Subscriber {
  id: string;
  /** Optimistic lock: every write expects the version it read and bumps it. */
  version: number;
  status: SubscriberStatus;
  channel: Canal;
  /** Cleared on unsubscribe. The only place a contact is stored in clear (AWS-owned key at rest). */
  contact?: string;
  contactHash: string;
  frequency: Frequencia;
  filters: Filters;
  consentAt: string;
  consentTextVersion: string;
  createdAt: string;
  confirmedAt?: string;
  cancelledAt?: string;
  /** Editais collected after this instant are "new" for the next digest. Starts at confirmation. */
  lastSentAt?: string;
  /** Ids of editais already delivered or handled (newest last, capped). */
  sentIds?: string[];
  /** Last delivery window handled (sent or empty). */
  lastWindowId?: string;
  lease?: { windowId: string; untilMs: number };
  /** Bumped to revoke every manage/unsubscribe link already issued. */
  tokenVersion: number;
  confirmTokenHash?: string;
  /** New contact waiting for its own confirmation. */
  pending?: PendingContact;
  /** Epoch seconds. DynamoDB TTL removes the item after this. */
  ttl?: number;
}

export interface ConfirmTokenRecord {
  subscriberId: string;
  expiresAtMs: number;
}

export interface OutboxEntry {
  id: string;
  kind: "confirmacao" | "digest";
  channel: Canal;
  toMasked: string;
  subject?: string;
  text: string;
  createdAt: string;
}

/** Persistence port. DynamoDB in production, an in-memory fake in tests. */
export interface SubscriptionStore {
  getSubscriber(id: string): Promise<Subscriber | null>;
  /** expectedVersion null: must not exist. Returns false when the condition failed. */
  putSubscriber(sub: Subscriber, expectedVersion: number | null): Promise<boolean>;
  deleteSubscriber(id: string): Promise<void>;
  /** Pages through subscribers. Cursor is opaque; null starts and ends. */
  scanSubscribers(cursor: string | null, limit: number): Promise<{ items: Subscriber[]; next: string | null }>;

  /** contactHash -> subscriberId pointer, created if absent. Returns the owner id (this one or the existing). */
  claimContact(contactHash: string, subscriberId: string): Promise<string>;
  findContact(contactHash: string): Promise<string | null>;
  releaseContact(contactHash: string, subscriberId: string): Promise<void>;

  putConfirmToken(tokenHash: string, rec: ConfirmTokenRecord, ttlSeconds: number): Promise<void>;
  getConfirmToken(tokenHash: string): Promise<ConfirmTokenRecord | null>;
  deleteConfirmToken(tokenHash: string): Promise<void>;

  /** Atomic counter: true when this hit is within `limit` for the window. */
  hit(scope: string, key: string, limit: number, ttlSeconds: number): Promise<boolean>;

  isSuppressed(contactHash: string): Promise<boolean>;
  suppress(contactHash: string): Promise<void>;

  /** App secret kept in the table (sandbox pepper only): created once, then always the same value. */
  getOrCreateSecret(name: string, make: () => string): Promise<string>;

  /** Fake outbox. addOutbox is idempotent by entry id. */
  addOutbox(subscriberId: string, entry: OutboxEntry, ttlSeconds: number): Promise<void>;
  listOutbox(subscriberId: string): Promise<OutboxEntry[]>;
}

/** Secret used to hash contacts and sign manage tokens. Never logged. */
export interface PepperProvider {
  get(): Promise<string>;
}

export interface Clock {
  nowMs(): number;
}
