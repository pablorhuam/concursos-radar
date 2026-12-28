import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SSMClient } from "@aws-sdk/client-ssm";
import { createSender, sendingEnabled, type Env } from "../messaging/factory.js";
import { SsmSecretReader } from "../pipeline/aws.js";
import { DynamoSubscriptionStore, SsmPepper, TablePepper } from "./dynamo-store.js";
import type { PepperProvider } from "./ports.js";

export function required(env: Env, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`missing environment variable ${name}`);
  return v;
}

export const isSandbox = (env: Env): boolean => env["SUBSCRIPTION_MODE"] === "sandbox";

export const log = (message: string, fields?: Record<string, unknown>): void => console.log(JSON.stringify({ message, ...fields }));

/** Shared wiring of the API and digest Lambdas. Real senders are only built inside createSender when SENDING_ENABLED=true. */
export async function buildRuntime(env: Env) {
  const store = new DynamoSubscriptionStore(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), required(env, "SUBSCRIBERS_TABLE"));
  const secrets = new SsmSecretReader(new SSMClient({}));
  const pepperParam = env["PEPPER_PARAM"];
  // Outside the sandbox the pepper must come from the owner-created SSM parameter; no silent fallback.
  const pepper: PepperProvider = pepperParam ? new SsmPepper(secrets, pepperParam) : isSandbox(env) ? new TablePepper(store) : failingPepper();
  const sender = await createSender(env, { store, secrets });
  let site: Promise<string> | undefined;
  const siteBaseUrl = (): Promise<string> => {
    site ??= env["SITE_BASE_URL"]
      ? Promise.resolve(env["SITE_BASE_URL"])
      : secrets.getSecret(required(env, "SITE_URL_PARAM")).then((v) => {
          if (!v || !/^https:\/\/[a-z0-9.-]+$/.test(v)) throw new Error("site url parameter missing or invalid");
          return v;
        });
    return site;
  };
  return { store, pepper, sender, siteBaseUrl, sandbox: isSandbox(env), sendingEnabled: sendingEnabled(env), clock: { nowMs: () => Date.now() } };
}

function failingPepper(): PepperProvider {
  return {
    get: () => Promise.reject(new Error("PEPPER_PARAM is required outside the sandbox")),
  };
}
