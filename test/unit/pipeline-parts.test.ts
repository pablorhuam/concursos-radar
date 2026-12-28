import { CopyObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ConditionalCheckFailedException, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { GetParameterCommand, ParameterNotFound, SSMClient } from "@aws-sdk/client-ssm";
import { mockClient } from "aws-sdk-client-mock";
import { describe, expect, it } from "vitest";
import { SAMPLE_BANNER, buildSampleData } from "../../scripts/build-sample-data.js";
import { ingestHeadlessOutput, parseClassifyOutput } from "../../src/collectors/headless.js";
import { isAllowedUrl } from "../../src/core/allowlist.js";
import { metaSchema } from "../../src/core/schema.js";
import { DynamoItemStore, DynamoRunLock, LOCK_ID, S3ObjectStore, SsmSecretReader } from "../../src/pipeline/aws.js";
import { dispatchHeadlessWorkflow } from "../../src/pipeline/dispatch.js";
import { withRetry } from "../../src/pipeline/retry.js";
import { makeEdital } from "./helpers.js";

describe("withRetry", () => {
  it("backs off exponentially and rethrows the last error", async () => {
    const sleeps: number[] = [];
    let n = 0;
    await expect(
      withRetry(async () => {
        n += 1;
        throw new Error(`fail ${n}`);
      }, { attempts: 3, baseMs: 10, sleep: async (ms) => void sleeps.push(ms) }),
    ).rejects.toThrow("fail 3");
    expect(sleeps).toEqual([10, 20]);
  });
});

describe("dispatchHeadlessWorkflow", () => {
  const base = { repository: "pablorhuam/concursos-radar" };
  const never = (): never => {
    throw new Error("fetch must not run");
  };

  it("skips when no parameter name is configured", async () => {
    const r = await dispatchHeadlessWorkflow({ ...base, tokenParamName: undefined, secrets: { getSecret: never }, fetchImpl: never });
    expect(r.status).toBe("skipped");
  });

  it("skips when the parameter holds no token", async () => {
    const r = await dispatchHeadlessWorkflow({ ...base, tokenParamName: "/p", secrets: { getSecret: async () => null }, fetchImpl: never });
    expect(r).toEqual({ status: "skipped", reason: "token ausente no parametro" });
  });

  it("posts workflow_dispatch for collect-headless.yml with the token and treats 204 as dispatched", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const r = await dispatchHeadlessWorkflow({
      ...base,
      tokenParamName: "/p",
      secrets: { getSecret: async () => "ghp_fake_for_test" },
      fetchImpl: async (u, init) => {
        calls.push({ url: String(u), init });
        return new Response(null, { status: 204 });
      },
    });
    expect(r.status).toBe("dispatched");
    expect(calls[0]?.url).toBe("https://api.github.com/repos/pablorhuam/concursos-radar/actions/workflows/collect-headless.yml/dispatches");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ ref: "main" });
  });

  it("sends the bucket and function as workflow_dispatch inputs (collect-headless.yml reads them)", async () => {
    let body = "";
    await dispatchHeadlessWorkflow({
      ...base,
      tokenParamName: "/p",
      inputs: { bucket: "b-123", function: "fn-1" },
      secrets: { getSecret: async () => "ghp_fake_for_test" },
      fetchImpl: async (_u, init) => {
        body = String(init?.body);
        return new Response(null, { status: 204 });
      },
    });
    expect(JSON.parse(body)).toEqual({ ref: "main", inputs: { bucket: "b-123", function: "fn-1" } });
  });

  it("reports failure on HTTP errors without leaking the token in the reason", async () => {
    const r = await dispatchHeadlessWorkflow({
      ...base,
      tokenParamName: "/p",
      secrets: { getSecret: async () => "ghp_fake_for_test" },
      fetchImpl: async () => new Response("nope", { status: 403 }),
    });
    expect(r).toEqual({ status: "failed", reason: "GitHub respondeu HTTP 403" });
  });

  it("rejects a malformed repository value", async () => {
    const r = await dispatchHeadlessWorkflow({ tokenParamName: "/p", repository: "x/../y z", secrets: { getSecret: never }, fetchImpl: never });
    expect(r.status).toBe("skipped");
  });
});

describe("headless output ingestion", () => {
  const item = {
    fonte: "web", urlOriginal: "https://www.gov.br/x", orgao: "Orgao", esfera: "federal", uf: "DF",
    titulo: "Concurso", publicadoEm: "2025-06-10", cargos: [{ nome: "Enfermeiro", escolaridade: "Superior" }],
  };
  it("forces fonte=headless and classifies by rules", () => {
    const r = ingestHeadlessOutput(JSON.stringify({ editais: [item] }), new Date("2025-06-15T00:00:00Z"));
    expect(r.ok).toBe(true);
    expect(r.editais[0]).toMatchObject({ fonte: "headless", carreiras: ["saude"], classificadoPor: "regra" });
  });
  it("oversized output is refused", () => {
    expect(ingestHeadlessOutput("x".repeat(1_100_000), new Date()).ok).toBe(false);
  });
  it("parseClassifyOutput maps only requested names and sends unknown ids to outras", () => {
    const m = parseClassifyOutput(
      '```json\n{"classificacoes":[{"nome":"Cargo A","carreiraId":"saude"},{"nome":"Cargo B","carreiraId":"x"},{"nome":"Intruso","carreiraId":"saude"}]}\n```',
      ["Cargo A", "Cargo B"],
    );
    expect([...(m ?? [])]).toEqual([["cargo a", "saude"], ["cargo b", "outras"]]);
    expect(parseClassifyOutput("not json", ["a"])).toBeNull();
  });
});

describe("AWS adapters (aws-sdk-client-mock)", () => {
  it("S3: put sends content type and cache control; copy replaces metadata; missing key reads as null", async () => {
    const s3 = mockClient(S3Client);
    s3.on(PutObjectCommand).resolves({});
    s3.on(CopyObjectCommand).resolves({});
    s3.on(GetObjectCommand).rejects(Object.assign(new Error("nf"), { name: "NoSuchKey" }));
    const store = new S3ObjectStore(new S3Client({}), "bucket-x");
    const opts = { contentType: "application/json; charset=utf-8", cacheControl: "public, max-age=60" };

    await store.put("editais.json", new Uint8Array([1]), opts);
    await store.copy("versions/a b/editais.json", "editais.json", opts);

    expect(s3.commandCalls(PutObjectCommand)[0]?.args[0].input).toMatchObject({ Bucket: "bucket-x", Key: "editais.json", ContentType: opts.contentType, CacheControl: opts.cacheControl });
    expect(s3.commandCalls(CopyObjectCommand)[0]?.args[0].input).toMatchObject({
      CopySource: "bucket-x/versions/a%20b/editais.json",
      MetadataDirective: "REPLACE",
      ContentType: opts.contentType,
    });
    expect(await store.get("nope")).toBeNull();
    s3.restore();
  });

  it("DynamoDB: create uses attribute_not_exists, update uses the hash condition, conflicts are reported, invalid rows are skipped", async () => {
    const ddb = mockClient(DynamoDBDocumentClient);
    const store = new DynamoItemStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), "tbl");
    const e = makeEdital({ id: "abc" });

    ddb.on(PutCommand).resolves({});
    expect(await store.upsert(e, "h2", null)).toBe("created");
    expect(await store.upsert(e, "h2", "h1")).toBe("updated");
    const inputs = ddb.commandCalls(PutCommand).map((c) => c.args[0].input);
    expect(inputs[0]?.ConditionExpression).toBe("attribute_not_exists(id)");
    expect(inputs[1]?.ConditionExpression).toBe("#h = :prev");
    expect(inputs[1]?.ExpressionAttributeValues).toEqual({ ":prev": "h1" });

    ddb.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: "x", $metadata: {} }));
    expect(await store.upsert(e, "h3", "h2")).toBe("conflict");

    ddb.on(ScanCommand).resolves({ Items: [{ id: "abc", hash: "h", data: JSON.stringify(e) }, { id: "bad", hash: "h", data: "{not json" }, { id: "bad2", hash: "h", data: JSON.stringify({ id: "bad2" }) }] });
    const all = await store.loadAll();
    expect(all.map((s) => s.edital.id)).toEqual(["abc"]);
    ddb.restore();
  });

  it("DynamoDB lock: conditional acquire with expiry, owner-checked release, conflict means held, loadAll ignores the lock row", async () => {
    const ddb = mockClient(DynamoDBDocumentClient);
    const lock = new DynamoRunLock(DynamoDBDocumentClient.from(new DynamoDBClient({})), "tbl");
    ddb.on(PutCommand).resolves({});
    expect(await lock.acquire("run-1", 360, 1_000_000_000)).toBe(true);
    const put = ddb.commandCalls(PutCommand)[0]?.args[0].input;
    expect(put?.ConditionExpression).toBe("attribute_not_exists(id) OR expiresAt < :now");
    expect(put?.ExpressionAttributeValues).toEqual({ ":now": 1_000_000 });
    expect(put?.Item).toMatchObject({ id: LOCK_ID, owner: "run-1", expiresAt: 1_000_360 });
    expect(put?.Item?.["ttl"]).toBeGreaterThan(1_000_360);

    ddb.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: "x", $metadata: {} }));
    expect(await lock.acquire("run-2", 360, 1_000_000_000)).toBe(false);
    ddb.on(PutCommand).rejects(new Error("throttled"));
    await expect(lock.acquire("run-2", 360, 1_000_000_000)).rejects.toThrow("throttled");

    ddb.on(DeleteCommand).resolves({});
    await lock.release("run-1");
    const del = ddb.commandCalls(DeleteCommand)[0]?.args[0].input;
    expect(del).toMatchObject({ Key: { id: LOCK_ID }, ConditionExpression: "#o = :owner", ExpressionAttributeValues: { ":owner": "run-1" } });
    ddb.on(DeleteCommand).rejects(new ConditionalCheckFailedException({ message: "x", $metadata: {} }));
    await expect(lock.release("run-1")).resolves.toBeUndefined();

    const store = new DynamoItemStore(DynamoDBDocumentClient.from(new DynamoDBClient({})), "tbl");
    ddb.on(ScanCommand).resolves({ Items: [{ id: LOCK_ID, owner: "run-1", expiresAt: 1 }] });
    expect(await store.loadAll()).toEqual([]);
    ddb.restore();
  });

  it("SSM: decrypts the parameter and maps ParameterNotFound to null", async () => {
    const ssm = mockClient(SSMClient);
    const reader = new SsmSecretReader(new SSMClient({}));
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: "v" } });
    expect(await reader.getSecret("/p")).toBe("v");
    expect(ssm.commandCalls(GetParameterCommand)[0]?.args[0].input).toEqual({ Name: "/p", WithDecryption: true });
    ssm.on(GetParameterCommand).rejects(new ParameterNotFound({ message: "x", $metadata: {} }));
    expect(await reader.getSecret("/p")).toBeNull();
    ssm.restore();
  });
});

describe("sample data builder", () => {
  const { editais, meta } = buildSampleData(new Date("2025-06-15T15:00:00Z"));
  it("labels every title and the meta as sample", () => {
    expect(editais.length).toBeGreaterThan(0);
    for (const e of editais) expect(e.titulo.startsWith("AMOSTRA:")).toBe(true);
    expect(meta.sample).toBe(true);
    expect(meta.banner).toBe(SAMPLE_BANNER);
    expect(metaSchema.safeParse(meta).success).toBe(true);
  });
  it("uses only root page links (no fabricated edital URL) on allowlisted hosts", () => {
    for (const e of editais) {
      expect(e.urlOriginal).toBe("https://www.gov.br/");
      expect(isAllowedUrl(e.urlOriginal)).toBe(true);
      expect(e.orgao).toContain("AMOSTRA");
    }
  });
});
