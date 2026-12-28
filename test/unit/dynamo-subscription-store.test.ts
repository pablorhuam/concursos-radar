import { ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS } from "../../src/core/filters.js";
import { DynamoSubscriptionStore, SsmPepper, TablePepper } from "../../src/subscriptions/dynamo-store.js";
import type { Subscriber } from "../../src/subscriptions/ports.js";

const condFail = () => new ConditionalCheckFailedException({ message: "x", $metadata: {} });
const sub = (over: Partial<Subscriber> = {}): Subscriber => ({
  id: "S".repeat(22), version: 1, status: "pendente", channel: "email", contact: "a.teste@exemplo.invalid", contactHash: "h".repeat(64), frequency: "diaria",
  filters: EMPTY_FILTERS, consentAt: "2026-01-05T12:00:00.000Z", consentTextVersion: "2026-01", createdAt: "2026-01-05T12:00:00.000Z", tokenVersion: 0, ...over,
});
const setup = () => {
  const ddb = mockClient(DynamoDBDocumentClient);
  const store = new DynamoSubscriptionStore(DynamoDBDocumentClient.from({} as never), "tbl", () => 1_800_000_000_000);
  return { ddb, store };
};

describe("DynamoSubscriptionStore", () => {
  it("putSubscriber is conditional: create needs a missing key, update needs the version read", async () => {
    const { ddb, store } = setup();
    ddb.on(PutCommand).resolves({});
    expect(await store.putSubscriber(sub({ ttl: 123 }), null)).toBe(true);
    expect(await store.putSubscriber(sub({ version: 4 }), 3)).toBe(true);
    const [create, update] = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(create?.ConditionExpression).toBe("attribute_not_exists(pk)");
    expect(create?.Item).toMatchObject({ pk: `SUB#${"S".repeat(22)}`, sk: "PROFILE", version: 1, ttl: 123 });
    expect(update?.ConditionExpression).toBe("#v = :v");
    expect(update?.ExpressionAttributeValues).toEqual({ ":v": 3 });
    ddb.on(PutCommand).rejects(condFail());
    expect(await store.putSubscriber(sub(), 1)).toBe(false);
  });

  it("rethrows errors that are not condition failures", async () => {
    const { ddb, store } = setup();
    ddb.on(PutCommand).rejects(new Error("throttled"));
    await expect(store.putSubscriber(sub(), null)).rejects.toThrow("throttled");
  });

  it("keys never contain a contact value, only keyed hashes and random ids", async () => {
    const { ddb, store } = setup();
    ddb.on(PutCommand).resolves({});
    ddb.on(GetCommand).resolves({});
    await store.claimContact("a".repeat(64), "id1");
    await store.suppress("b".repeat(64));
    await store.putConfirmToken("c".repeat(64), { subscriberId: "id1", expiresAtMs: 1 }, 100);
    const keys = ddb.commandCalls(PutCommand).map((c) => String(c.args[0].input.Item?.["pk"]));
    expect(keys).toEqual([`CONTACT#${"a".repeat(64)}`, `SUPP#${"b".repeat(64)}`, `TOK#${"c".repeat(64)}`]);
    const supp = ddb.commandCalls(PutCommand)[1]?.args[0].input.Item;
    expect(Object.keys(supp ?? {}).sort()).toEqual(["createdAt", "pk", "sk"]); // suppression keeps only the hash
  });

  it("claimContact returns the existing owner when the pointer exists", async () => {
    const { ddb, store } = setup();
    ddb.on(PutCommand).rejects(condFail());
    ddb.on(GetCommand).resolves({ Item: { subscriberId: "other" } });
    expect(await store.claimContact("h", "me")).toBe("other");
  });

  it("releaseContact only deletes its own pointer", async () => {
    const { ddb, store } = setup();
    ddb.on(DeleteCommand).rejects(condFail());
    await expect(store.releaseContact("h", "me")).resolves.toBeUndefined();
    expect(ddb.commandCalls(DeleteCommand)[0]?.args[0].input.ConditionExpression).toBe("subscriberId = :s");
  });

  it("hit is an atomic conditional counter with a TTL", async () => {
    const { ddb, store } = setup();
    ddb.on(UpdateCommand).resolvesOnce({}).rejectsOnce(condFail());
    expect(await store.hit("ip", "k", 5, 7200)).toBe(true);
    expect(await store.hit("ip", "k", 5, 7200)).toBe(false);
    const input = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(input?.Key).toEqual({ pk: "RL#ip#k", sk: "-" });
    expect(input?.ConditionExpression).toBe("attribute_not_exists(n) OR n < :limit");
    expect(input?.ExpressionAttributeValues).toMatchObject({ ":limit": 5, ":one": 1, ":ttl": 1_800_000_000 + 7200 });
  });

  it("outbox entries carry a 7 day TTL and a duplicate key is ignored", async () => {
    const { ddb, store } = setup();
    ddb.on(PutCommand).resolvesOnce({}).rejectsOnce(condFail());
    const entry = { id: "m1", kind: "digest" as const, channel: "email" as const, toMasked: "a***@e***.invalid", text: "t", createdAt: "2026-01-05T12:00:00.000Z" };
    await store.addOutbox("s1", entry, 7 * 86400);
    await expect(store.addOutbox("s1", entry, 7 * 86400)).resolves.toBeUndefined();
    expect(ddb.commandCalls(PutCommand)[0]?.args[0].input.Item).toMatchObject({ pk: "SUB#s1", sk: "OUT#m1", ttl: 1_800_000_000 + 7 * 86400 });
    ddb.on(QueryCommand).resolves({ Items: [{ data: JSON.stringify(entry) }, { data: "{not json" }] });
    expect(await store.listOutbox("s1")).toEqual([entry]);
  });

  it("scan returns only profiles and pages with an opaque cursor", async () => {
    const { ddb, store } = setup();
    ddb.on(ScanCommand).resolvesOnce({ Items: [{ data: JSON.stringify(sub()) }, { data: "garbage" }], LastEvaluatedKey: { pk: "x", sk: "PROFILE" } }).resolvesOnce({ Items: [] });
    const p1 = await store.scanSubscribers(null, 50);
    expect(p1.items).toHaveLength(1);
    expect(p1.next).not.toBeNull();
    expect(ddb.commandCalls(ScanCommand)[0]?.args[0].input.FilterExpression).toBe("sk = :p");
    const p2 = await store.scanSubscribers(p1.next, 50);
    expect(p2.next).toBeNull();
    expect(ddb.commandCalls(ScanCommand)[1]?.args[0].input.ExclusiveStartKey).toEqual({ pk: "x", sk: "PROFILE" });
  });

  it("getOrCreateSecret creates once and survives a lost race", async () => {
    const { ddb, store } = setup();
    ddb.on(GetCommand).resolvesOnce({}).resolvesOnce({ Item: { value: "winner" } });
    ddb.on(PutCommand).rejects(condFail());
    expect(await store.getOrCreateSecret("pepper", () => "mine")).toBe("winner");
  });
});

describe("pepper providers", () => {
  it("SsmPepper refuses a missing or short value (no weak fallback) and caches a good one", async () => {
    await expect(new SsmPepper({ getSecret: async () => null }, "/p").get()).rejects.toThrow();
    await expect(new SsmPepper({ getSecret: async () => "short" }, "/p").get()).rejects.toThrow();
    let n = 0;
    const p = new SsmPepper({ getSecret: async () => (n++, "x".repeat(40)) }, "/p");
    await p.get();
    await p.get();
    expect(n).toBe(1);
  });
  it("TablePepper (sandbox) reads the table secret once", async () => {
    let n = 0;
    const p = new TablePepper({ getOrCreateSecret: async () => (n++, "t".repeat(40)) });
    expect(await p.get()).toBe("t".repeat(40));
    await p.get();
    expect(n).toBe(1);
  });
});
