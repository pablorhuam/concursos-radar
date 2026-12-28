import { handleApi, MAX_BODY_BYTES } from "./api.js";
import { SubscriptionService } from "./service.js";
import { buildRuntime, log, required } from "./runtime.js";

interface FunctionUrlEvent {
  rawPath?: string;
  queryStringParameters?: Record<string, string> | null;
  headers?: Record<string, string> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string; sourceIp?: string } };
}

interface FunctionUrlResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

let runtime: ReturnType<typeof buildRuntime> | undefined;

/**
 * Lambda Function URL entry point (payload v2) for /api/*.
 * Environment: SUBSCRIBERS_TABLE, SITE_URL_PARAM (SSM name) or SITE_BASE_URL, ORIGIN_VERIFY, SUBSCRIPTION_MODE
 * ("sandbox" only in preview), SENDING_ENABLED ("true" turns real senders on; default false), PEPPER_PARAM (SSM name).
 */
export async function handler(event: FunctionUrlEvent): Promise<FunctionUrlResult> {
  runtime ??= buildRuntime(process.env);
  const rt = await runtime;
  const service = new SubscriptionService({ ...rt, log });
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(event.headers ?? {})) headers[k.toLowerCase()] = v;
  const rawBody = event.body ?? undefined;
  // Refuse oversized bodies before decoding anything (base64 is ~4/3 of the decoded size).
  if (rawBody !== undefined && rawBody.length > MAX_BODY_BYTES * 2) {
    return { statusCode: 413, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: JSON.stringify({ ok: false, code: "corpo_grande" }) };
  }
  const body = rawBody !== undefined && event.isBase64Encoded ? Buffer.from(rawBody, "base64").toString("utf8") : rawBody;
  const res = await handleApi(
    {
      method: event.requestContext?.http?.method ?? "GET",
      path: event.rawPath ?? "/",
      query: { ...(event.queryStringParameters ?? {}) },
      headers,
      body,
      sourceIp: event.requestContext?.http?.sourceIp ?? "unknown",
    },
    service,
    { sandbox: rt.sandbox, sendingEnabled: rt.sendingEnabled, // Required: a missing value must fail the request, never silently turn the check off.
      originVerify: required(process.env, "ORIGIN_VERIFY"), siteBaseUrl: rt.siteBaseUrl },
    log,
  );
  return { statusCode: res.status, headers: res.headers, body: res.body };
}
