import type { Edital } from "../core/types.js";

export interface PutOptions {
  contentType: string;
  cacheControl: string;
}

/** Object storage (S3). Each put and copy replaces one object atomically. */
export interface ObjectStore {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, body: Uint8Array, opts: PutOptions): Promise<void>;
  /** Server-side copy; the destination gets the given content type and cache headers. */
  copy(srcKey: string, destKey: string, opts: PutOptions): Promise<void>;
  list(prefix: string): Promise<string[]>;
  delete(key: string): Promise<void>;
}

export interface StoredItem {
  edital: Edital;
  /** Content hash used as the optimistic-lock token for conditional writes. */
  hash: string;
}

export type UpsertResult = "created" | "updated" | "conflict";

/** Dedupe store (DynamoDB). Writes are conditional and idempotent by edital id. */
export interface ItemStore {
  loadAll(): Promise<StoredItem[]>;
  /** expectedHash null means the item must not exist yet. */
  upsert(edital: Edital, hash: string, expectedHash: string | null): Promise<UpsertResult>;
}

export interface SecretReader {
  /** Returns the decrypted value, or null when the parameter does not exist. */
  getSecret(name: string): Promise<string | null>;
}

/** Lightweight mutual exclusion between pipeline runs (DynamoDB conditional item with TTL). */
export interface RunLock {
  /** True when this caller now holds the lock; false when another run holds it and it has not expired. */
  acquire(owner: string, ttlSeconds: number, nowMs: number): Promise<boolean>;
  /** Releases only a lock still held by this owner. Never throws on "not held". */
  release(owner: string): Promise<void>;
}
