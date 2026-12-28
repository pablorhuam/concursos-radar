import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { ConfirmTokenRecord, OutboxEntry, PepperProvider, Subscriber, SubscriptionStore } from "./ports.js";
import type { SecretReader } from "../pipeline/ports.js";
import { randomToken } from "./tokens.js";

/**
 * Table `concursos-radar-<stage>-subscribers`, partition key `pk` (S), sort key `sk` (S), TTL attribute `ttl`.
 *   SUB#<id> / PROFILE        data (JSON Subscriber), version (N), ttl for unconfirmed and cancelled profiles
 *   SUB#<id> / OUT#<msgId>    fake outbox entry (contact masked), ttl 7 days
 *   CONTACT#<hmac> / -        subscriberId pointer (dedupe), no contact value
 *   TOK#<sha256> / -          confirmation token record, ttl 48h + 1h
 *   SUPP#<hmac> / -           suppression (keyed hash only), no ttl
 *   RL#<scope>#<key> / -      rate-limit counter, ttl 2h or 2 days
 *   CFG#<name> / -            sandbox-only secret created on first use
 */
const SK_PROFILE = "PROFILE";
const SK_NONE = "-";

const isConditionFailed = (err: unknown): boolean => err instanceof ConditionalCheckFailedException || (err as { name?: string } | null)?.name === "ConditionalCheckFailedException";

export class DynamoSubscriptionStore implements SubscriptionStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly table: string,
    private readonly now: () => number = Date.now,
  ) {}

  private ttl(seconds: number): number {
    return Math.floor(this.now() / 1000) + seconds;
  }

  async getSubscriber(id: string): Promise<Subscriber | null> {
    const out = await this.client.send(new GetCommand({ TableName: this.table, Key: { pk: `SUB#${id}`, sk: SK_PROFILE } }));
    return parseSubscriber(out.Item);
  }

  async putSubscriber(sub: Subscriber, expectedVersion: number | null): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.table,
          Item: { pk: `SUB#${sub.id}`, sk: SK_PROFILE, version: sub.version, data: JSON.stringify(sub), ...(sub.ttl ? { ttl: sub.ttl } : {}) },
          ...(expectedVersion === null
            ? { ConditionExpression: "attribute_not_exists(pk)" }
            : { ConditionExpression: "#v = :v", ExpressionAttributeNames: { "#v": "version" }, ExpressionAttributeValues: { ":v": expectedVersion } }),
        }),
      );
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async deleteSubscriber(id: string): Promise<void> {
    await this.client.send(new DeleteCommand({ TableName: this.table, Key: { pk: `SUB#${id}`, sk: SK_PROFILE } }));
  }

  async scanSubscribers(cursor: string | null, limit: number): Promise<{ items: Subscriber[]; next: string | null }> {
    const start = cursor ? (JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>) : undefined;
    const out = await this.client.send(
      new ScanCommand({
        TableName: this.table,
        Limit: limit,
        ExclusiveStartKey: start,
        FilterExpression: "sk = :p",
        ExpressionAttributeValues: { ":p": SK_PROFILE },
      }),
    );
    const items = (out.Items ?? []).map(parseSubscriber).filter((s): s is Subscriber => s !== null);
    return { items, next: out.LastEvaluatedKey ? Buffer.from(JSON.stringify(out.LastEvaluatedKey)).toString("base64url") : null };
  }

  async claimContact(contactHash: string, subscriberId: string): Promise<string> {
    try {
      await this.client.send(
        new PutCommand({ TableName: this.table, Item: { pk: `CONTACT#${contactHash}`, sk: SK_NONE, subscriberId }, ConditionExpression: "attribute_not_exists(pk)" }),
      );
      return subscriberId;
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
      return (await this.findContact(contactHash)) ?? subscriberId;
    }
  }

  async findContact(contactHash: string): Promise<string | null> {
    const out = await this.client.send(new GetCommand({ TableName: this.table, Key: { pk: `CONTACT#${contactHash}`, sk: SK_NONE } }));
    return typeof out.Item?.["subscriberId"] === "string" ? out.Item["subscriberId"] : null;
  }

  async releaseContact(contactHash: string, subscriberId: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { pk: `CONTACT#${contactHash}`, sk: SK_NONE },
          ConditionExpression: "subscriberId = :s",
          ExpressionAttributeValues: { ":s": subscriberId },
        }),
      );
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
    }
  }

  async putConfirmToken(tokenHash: string, rec: ConfirmTokenRecord, ttlSeconds: number): Promise<void> {
    await this.client.send(new PutCommand({ TableName: this.table, Item: { pk: `TOK#${tokenHash}`, sk: SK_NONE, subscriberId: rec.subscriberId, expiresAtMs: rec.expiresAtMs, ttl: this.ttl(ttlSeconds) } }));
  }

  async getConfirmToken(tokenHash: string): Promise<ConfirmTokenRecord | null> {
    const out = await this.client.send(new GetCommand({ TableName: this.table, Key: { pk: `TOK#${tokenHash}`, sk: SK_NONE } }));
    const it = out.Item;
    return it && typeof it["subscriberId"] === "string" && typeof it["expiresAtMs"] === "number" ? { subscriberId: it["subscriberId"], expiresAtMs: it["expiresAtMs"] } : null;
  }

  async deleteConfirmToken(tokenHash: string): Promise<void> {
    await this.client.send(new DeleteCommand({ TableName: this.table, Key: { pk: `TOK#${tokenHash}`, sk: SK_NONE } }));
  }

  async hit(scope: string, key: string, limit: number, ttlSeconds: number): Promise<boolean> {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk: `RL#${scope}#${key}`, sk: SK_NONE },
          UpdateExpression: "ADD n :one SET #t = if_not_exists(#t, :ttl)",
          ConditionExpression: "attribute_not_exists(n) OR n < :limit",
          ExpressionAttributeNames: { "#t": "ttl" },
          ExpressionAttributeValues: { ":one": 1, ":limit": limit, ":ttl": this.ttl(ttlSeconds) },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async isSuppressed(contactHash: string): Promise<boolean> {
    const out = await this.client.send(new GetCommand({ TableName: this.table, Key: { pk: `SUPP#${contactHash}`, sk: SK_NONE } }));
    return out.Item !== undefined;
  }

  async suppress(contactHash: string): Promise<void> {
    await this.client.send(new PutCommand({ TableName: this.table, Item: { pk: `SUPP#${contactHash}`, sk: SK_NONE, createdAt: new Date(this.now()).toISOString() } }));
  }

  async getOrCreateSecret(name: string, make: () => string): Promise<string> {
    const key = { pk: `CFG#${name}`, sk: SK_NONE };
    const got = await this.client.send(new GetCommand({ TableName: this.table, Key: key }));
    if (typeof got.Item?.["value"] === "string") return got.Item["value"];
    const value = make();
    try {
      await this.client.send(new PutCommand({ TableName: this.table, Item: { ...key, value }, ConditionExpression: "attribute_not_exists(pk)" }));
      return value;
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
      const again = await this.client.send(new GetCommand({ TableName: this.table, Key: key }));
      return String(again.Item?.["value"] ?? value);
    }
  }

  async addOutbox(subscriberId: string, entry: OutboxEntry, ttlSeconds: number): Promise<void> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.table,
          Item: { pk: `SUB#${subscriberId}`, sk: `OUT#${entry.id}`, data: JSON.stringify(entry), ttl: this.ttl(ttlSeconds) },
          ConditionExpression: "attribute_not_exists(pk)",
        }),
      );
    } catch (err) {
      if (!isConditionFailed(err)) throw err; // same idempotency key: already stored
    }
  }

  async listOutbox(subscriberId: string): Promise<OutboxEntry[]> {
    const out = await this.client.send(
      new QueryCommand({ TableName: this.table, KeyConditionExpression: "pk = :p AND begins_with(sk, :o)", ExpressionAttributeValues: { ":p": `SUB#${subscriberId}`, ":o": "OUT#" } }),
    );
    const list: OutboxEntry[] = [];
    for (const it of out.Items ?? []) {
      try {
        list.push(JSON.parse(String(it["data"])) as OutboxEntry);
      } catch {
        /* skip a corrupt entry */
      }
    }
    return list;
  }
}

function parseSubscriber(item: Record<string, unknown> | undefined): Subscriber | null {
  if (!item || typeof item["data"] !== "string") return null;
  try {
    const s = JSON.parse(item["data"]) as Subscriber;
    return typeof s.id === "string" && typeof s.version === "number" ? s : null;
  } catch {
    return null;
  }
}

export class SsmPepper implements PepperProvider {
  private cached: string | undefined;
  constructor(
    private readonly secrets: SecretReader,
    private readonly name: string,
  ) {}
  async get(): Promise<string> {
    if (this.cached) return this.cached;
    const v = await this.secrets.getSecret(this.name);
    if (!v || v.length < 32) throw new Error("pepper parameter missing or too short");
    this.cached = v;
    return v;
  }
}

/** Sandbox only: the pepper is created once in the table so the preview needs no owner step. */
export class TablePepper implements PepperProvider {
  private cached: string | undefined;
  constructor(private readonly store: Pick<SubscriptionStore, "getOrCreateSecret">) {}
  async get(): Promise<string> {
    this.cached ??= await this.store.getOrCreateSecret("pepper", randomToken);
    return this.cached;
  }
}

