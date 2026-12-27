import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, PutCommand, ScanCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { GetParameterCommand, ParameterNotFound, type SSMClient } from "@aws-sdk/client-ssm";
import { editalSchema } from "../core/schema.js";
import type { Edital } from "../core/types.js";
import type { ItemStore, ObjectStore, PutOptions, RunLock, SecretReader, StoredItem, UpsertResult } from "./ports.js";

function isNoSuchKey(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === "NoSuchKey" || name === "NotFound";
}

export class S3ObjectStore implements ObjectStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return (await out.Body?.transformToByteArray()) ?? null;
    } catch (err) {
      if (isNoSuchKey(err)) return null;
      throw err;
    }
  }

  async put(key: string, body: Uint8Array, opts: PutOptions): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: opts.contentType,
        CacheControl: opts.cacheControl,
      }),
    );
  }

  async copy(srcKey: string, destKey: string, opts: PutOptions): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: destKey,
        CopySource: `${this.bucket}/${encodeURIComponent(srcKey).replace(/%2F/g, "/")}`,
        MetadataDirective: "REPLACE",
        ContentType: opts.contentType,
        CacheControl: opts.cacheControl,
      }),
    );
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const out = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const o of out.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

/** Table layout: partition key "id" (S); attributes "hash" (S) and "data" (S, JSON of the edital). */
/** Stored items expire from DynamoDB after 120 days (TTL attribute `ttl`, enabled by the IaC). */
export const ITEM_TTL_SECONDS = 120 * 86_400;

export class DynamoItemStore implements ItemStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly table: string,
  ) {}

  async loadAll(): Promise<StoredItem[]> {
    const items: StoredItem[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const out = await this.client.send(new ScanCommand({ TableName: this.table, ExclusiveStartKey: startKey }));
      for (const row of out.Items ?? []) {
        const parsed = parseRow(row);
        if (parsed) items.push(parsed);
      }
      startKey = out.LastEvaluatedKey;
    } while (startKey);
    return items;
  }

  async upsert(edital: Edital, hash: string, expectedHash: string | null): Promise<UpsertResult> {
    const base = { TableName: this.table, Item: { id: edital.id, hash, data: JSON.stringify(edital), ttl: Math.floor(Date.now() / 1000) + ITEM_TTL_SECONDS } };
    try {
      if (expectedHash === null) {
        await this.client.send(new PutCommand({ ...base, ConditionExpression: "attribute_not_exists(id)" }));
        return "created";
      }
      await this.client.send(
        new PutCommand({
          ...base,
          ConditionExpression: "#h = :prev",
          ExpressionAttributeNames: { "#h": "hash" },
          ExpressionAttributeValues: { ":prev": expectedHash },
        }),
      );
      return "updated";
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return "conflict";
      throw err;
    }
  }
}

/** Id of the lock item. It has no `data`/`hash` attributes, so loadAll ignores it. */
export const LOCK_ID = "lock#pipeline";

/**
 * Lock as one item in the items table. `expiresAt` (epoch seconds) is checked in the condition, so a
 * crashed run releases itself even though DynamoDB TTL deletion is lazy (up to ~48h); `ttl` only cleans up.
 */
export class DynamoRunLock implements RunLock {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly table: string,
  ) {}

  async acquire(owner: string, ttlSeconds: number, nowMs: number): Promise<boolean> {
    const nowS = Math.floor(nowMs / 1000);
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.table,
          Item: { id: LOCK_ID, owner, expiresAt: nowS + ttlSeconds, ttl: nowS + ttlSeconds + 3600 },
          ConditionExpression: "attribute_not_exists(id) OR expiresAt < :now",
          ExpressionAttributeValues: { ":now": nowS },
        }),
      );
      return true;
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return false;
      throw err;
    }
  }

  async release(owner: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.table,
          Key: { id: LOCK_ID },
          ConditionExpression: "#o = :owner",
          ExpressionAttributeNames: { "#o": "owner" },
          ExpressionAttributeValues: { ":owner": owner },
        }),
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return;
      throw err;
    }
  }
}

function parseRow(row: Record<string, unknown>): StoredItem | null {
  if (typeof row["data"] !== "string" || typeof row["hash"] !== "string") return null;
  try {
    const edital = editalSchema.safeParse(JSON.parse(row["data"]));
    return edital.success ? { edital: edital.data, hash: row["hash"] } : null;
  } catch {
    return null;
  }
}

export class SsmSecretReader implements SecretReader {
  constructor(private readonly client: SSMClient) {}

  async getSecret(name: string): Promise<string | null> {
    try {
      const out = await this.client.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
      return out.Parameter?.Value ?? null;
    } catch (err) {
      if (err instanceof ParameterNotFound) return null;
      throw err;
    }
  }
}
