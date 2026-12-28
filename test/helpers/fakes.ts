import type { Edital } from "../../src/core/types.js";
import type { ItemStore, ObjectStore, PutOptions, RunLock, StoredItem, UpsertResult } from "../../src/pipeline/ports.js";

export interface PutRecord {
  key: string;
  body: Uint8Array;
  opts: PutOptions;
}

/** In-memory S3 with call log and failure injection. */
export class MemoryObjectStore implements ObjectStore {
  readonly files = new Map<string, { body: Uint8Array; opts: PutOptions }>();
  readonly puts: PutRecord[] = [];
  readonly copies: { src: string; dest: string; opts: PutOptions }[] = [];
  /** Throw when a put/copy targets a key matching this predicate. */
  failOn: ((op: "put" | "copy", key: string) => boolean) | null = null;

  seed(key: string, content: string | Uint8Array): void {
    const body = typeof content === "string" ? new TextEncoder().encode(content) : content;
    this.files.set(key, { body, opts: { contentType: "application/json", cacheControl: "" } });
  }

  text(key: string): string | null {
    const f = this.files.get(key);
    return f ? new TextDecoder().decode(f.body) : null;
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.files.get(key)?.body ?? null;
  }

  async put(key: string, body: Uint8Array, opts: PutOptions): Promise<void> {
    if (this.failOn?.("put", key)) throw new Error(`injected put failure: ${key}`);
    this.puts.push({ key, body, opts });
    this.files.set(key, { body, opts });
  }

  async copy(src: string, dest: string, opts: PutOptions): Promise<void> {
    if (this.failOn?.("copy", dest)) throw new Error(`injected copy failure: ${dest}`);
    const f = this.files.get(src);
    if (!f) throw new Error(`copy source missing: ${src}`);
    this.copies.push({ src, dest, opts });
    this.files.set(dest, { body: f.body, opts });
  }

  async list(prefix: string): Promise<string[]> {
    return [...this.files.keys()].filter((k) => k.startsWith(prefix));
  }

  async delete(key: string): Promise<void> {
    this.files.delete(key);
  }
}

/** In-memory DynamoDB with the same conditional-write semantics as the real adapter. */
export class MemoryItemStore implements ItemStore {
  readonly rows = new Map<string, StoredItem>();
  /** Force the next upserts for these ids to report a conflict. */
  conflictIds = new Set<string>();

  async loadAll(): Promise<StoredItem[]> {
    return [...this.rows.values()];
  }

  async upsert(edital: Edital, hash: string, expectedHash: string | null): Promise<UpsertResult> {
    const cur = this.rows.get(edital.id);
    if (this.conflictIds.has(edital.id)) return "conflict";
    if (expectedHash === null) {
      if (cur) return "conflict";
      this.rows.set(edital.id, { edital, hash });
      return "created";
    }
    if (!cur || cur.hash !== expectedHash) return "conflict";
    this.rows.set(edital.id, { edital, hash });
    return "updated";
  }
}

/** In-memory lock with the same semantics as DynamoRunLock (expiry checked on acquire, owner-checked release). */
export class MemoryRunLock implements RunLock {
  holder: { owner: string; expiresAtS: number } | null = null;
  acquires = 0;
  releases = 0;

  async acquire(owner: string, ttlSeconds: number, nowMs: number): Promise<boolean> {
    const nowS = Math.floor(nowMs / 1000);
    if (this.holder && this.holder.expiresAtS >= nowS) return false;
    this.holder = { owner, expiresAtS: nowS + ttlSeconds };
    this.acquires += 1;
    return true;
  }

  async release(owner: string): Promise<void> {
    if (this.holder?.owner === owner) {
      this.holder = null;
      this.releases += 1;
    }
  }
}
