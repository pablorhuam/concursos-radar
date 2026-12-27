// Publishes clearly labelled sample data (meta.sample=true, banner) to a stage bucket so a preview URL shows a
// working page. Never overwrites existing data unless --force. Uses the S3 SDK with the ambient AWS credentials.
//
//   SITE_BUCKET=<bucket> npx tsx scripts/seed-sample.ts [--force]
//
// The bucket name is the stack output SiteBucketName (see docs/RUNBOOK.md).
import { HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { pathToFileURL } from "node:url";
import { buildSampleData } from "./build-sample-data.js";

const JSON_TYPE = "application/json; charset=utf-8";
const CACHE = "public, max-age=60";

export interface SeedClient {
  exists(key: string): Promise<boolean>;
  put(key: string, body: string): Promise<void>;
}

export function s3SeedClient(bucket: string, s3 = new S3Client({})): SeedClient {
  return {
    async exists(key) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (status === 404) return false;
        throw err;
      }
    },
    async put(key, body) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: JSON_TYPE, CacheControl: CACHE }));
    },
  };
}

/** Returns true when the sample was written, false when existing data was kept. editais.json goes first, meta.json last. */
export async function seedSample(client: SeedClient, now: Date, force: boolean): Promise<boolean> {
  if (!force && ((await client.exists("editais.json")) || (await client.exists("meta.json")))) return false;
  const { editais, meta } = buildSampleData(now);
  await client.put("editais.json", JSON.stringify({ editais }));
  await client.put("meta.json", JSON.stringify(meta));
  return true;
}

async function main(): Promise<void> {
  const bucket = process.env["SITE_BUCKET"];
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucket)) {
    console.error("SITE_BUCKET is missing or not a valid bucket name");
    process.exit(2);
  }
  const wrote = await seedSample(s3SeedClient(bucket), new Date(), process.argv.includes("--force"));
  console.log(wrote ? "seed-sample: sample data published (sample=true)" : "seed-sample: data already present, kept (use --force to overwrite)");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
