import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { SSMClient } from "@aws-sdk/client-ssm";
import { createDouCollector, HttpDouSource } from "../collectors/dou.js";
import type { Collector } from "../collectors/types.js";
import { DynamoItemStore, DynamoRunLock, S3ObjectStore, SsmSecretReader } from "./aws.js";
import { dispatchHeadlessWorkflow } from "./dispatch.js";
import { runPipeline, type PipelineEvent, type PipelineSummary } from "./handler.js";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing environment variable ${name}`);
  return v;
}

function parseEvent(raw: unknown): PipelineEvent {
  const e = (raw ?? {}) as { mode?: unknown; headlessError?: unknown };
  if (e.mode === "ingest") {
    return typeof e.headlessError === "string" && e.headlessError
      ? { mode: "ingest", headlessError: e.headlessError.slice(0, 300) }
      : { mode: "ingest" };
  }
  return { mode: "collect" };
}

/**
 * Lambda entry point. Environment: SITE_BUCKET, ITEMS_TABLE (required);
 * DOU_URL_TEMPLATE (optional, must contain {day}, an authorized endpoint);
 * HEADLESS_TOKEN_PARAM (SSM parameter name), GITHUB_REPOSITORY (owner/repo).
 */
export async function handler(raw: unknown): Promise<PipelineSummary> {
  const event = parseEvent(raw);
  const objects = new S3ObjectStore(new S3Client({}), required("SITE_BUCKET"));
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const items = new DynamoItemStore(doc, required("ITEMS_TABLE"));
  const lock = new DynamoRunLock(doc, required("ITEMS_TABLE"));
  const collectors: Collector[] = [];
  const template = process.env["DOU_URL_TEMPLATE"];
  if (template) {
    collectors.push(
      createDouCollector({ source: new HttpDouSource({ urlForDay: (day) => template.replace("{day}", day) }) }),
    );
  }
  const dispatch = process.env["GITHUB_REPOSITORY"]
    ? () =>
        dispatchHeadlessWorkflow({
          tokenParamName: process.env["HEADLESS_TOKEN_PARAM"],
          repository: process.env["GITHUB_REPOSITORY"] ?? "",
          inputs: { bucket: required("SITE_BUCKET"), function: process.env["AWS_LAMBDA_FUNCTION_NAME"] ?? "" },
          secrets: new SsmSecretReader(new SSMClient({})),
        })
    : undefined;
  const summary = await runPipeline(event, {
    objects,
    items,
    lock,
    collectors,
    ...(dispatch ? { dispatch } : {}),
    log: (message, fields) => console.log(JSON.stringify({ message, ...fields })),
  });
  if (summary.published) console.log(JSON.stringify(successMetric()));
  return summary;
}

export const METRIC_NAMESPACE = "ConcursosRadar";
export const METRIC_PUBLISH_SUCCESS = "PublishSuccess";

/** CloudWatch Embedded Metric Format line: counts one successful publish (read by the "no success in 13h" alarm). */
export function successMetric(): Record<string, unknown> {
  return {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [[]], Metrics: [{ Name: METRIC_PUBLISH_SUCCESS, Unit: "Count" }] }],
    },
    [METRIC_PUBLISH_SUCCESS]: 1,
  };
}
