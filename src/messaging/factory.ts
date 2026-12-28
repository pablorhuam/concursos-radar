import { SESv2Client } from "@aws-sdk/client-sesv2";
import { SSMClient } from "@aws-sdk/client-ssm";
import { SsmSecretReader } from "../pipeline/aws.js";
import type { Canal } from "../core/subscription.js";
import type { SecretReader } from "../pipeline/ports.js";
import type { SubscriptionStore } from "../subscriptions/ports.js";
import { FakeSender } from "./fake-sender.js";
import type { MessageSender } from "./ports.js";
import { SesEmailSender } from "./ses-sender.js";
import { WhatsAppCloudSender } from "./whatsapp-sender.js";

export type Env = Record<string, string | undefined>;

/** Real sending is on only for the literal string "true". Anything else (absent, "1", "TRUE") is off. */
export function sendingEnabled(env: Env): boolean {
  return env["SENDING_ENABLED"] === "true";
}

export interface SenderDeps {
  store: Pick<SubscriptionStore, "addOutbox">;
  /** Injected for tests. Defaults build real AWS clients, and are only reached when sending is enabled. */
  secrets?: SecretReader;
  sesClient?: Pick<SESv2Client, "send">;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * The only place a real sender can be built. With SENDING_ENABLED not "true" it returns the FakeSender without touching
 * SES, SSM or the network. With it on, every required parameter must exist, otherwise it throws at start-up
 * (the Lambda then fails loudly instead of silently dropping messages).
 */
export async function createSender(env: Env, deps: SenderDeps): Promise<MessageSender> {
  const fake = new FakeSender(deps.store, deps.now);
  if (!sendingEnabled(env)) return fake;

  const need = (name: string): string => {
    const v = env[name];
    if (!v) throw new Error(`SENDING_ENABLED=true requires ${name}`);
    return v;
  };
  const from = need("EMAIL_FROM");
  const tokenParam = need("WHATSAPP_TOKEN_PARAM");
  const phoneNumberId = need("WHATSAPP_PHONE_NUMBER_ID");
  const templateConfirm = need("WHATSAPP_TEMPLATE_CONFIRM");
  const templateDigest = need("WHATSAPP_TEMPLATE_DIGEST");
  const secrets = deps.secrets ?? new SsmSecretReader(new SSMClient({}));
  const token = await secrets.getSecret(tokenParam);
  if (!token) throw new Error(`SENDING_ENABLED=true but parameter ${tokenParam} is empty or missing`);

  const email = new SesEmailSender(deps.sesClient ?? new SESv2Client({}), from, env["SES_CONFIGURATION_SET"]);
  const whatsapp = new WhatsAppCloudSender(
    { phoneNumberId, token, templateConfirm, templateDigest, language: env["WHATSAPP_LANGUAGE"] ?? "pt_BR", graphVersion: env["WHATSAPP_GRAPH_VERSION"] ?? "v21.0" },
    deps.fetchImpl,
  );
  return {
    send: (channel: Canal, to, m) => (channel === "email" ? email.send(channel, to, m) : whatsapp.send(channel, to, m)),
  };
}
