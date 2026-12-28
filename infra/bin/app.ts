import { App } from "aws-cdk-lib";
import { resolve } from "node:path";
import { GithubStack } from "../lib/github-stack.js";
import { names, PROJECT, SiteStack, type Stage } from "../lib/site-stack.js";

const app = new App();
// Account comes from the CLI credentials (CDK_DEFAULT_ACCOUNT); nothing is hardcoded.
const env = { account: process.env["CDK_DEFAULT_ACCOUNT"], region: "us-east-1" };

const ctx = (key: string): string | undefined => {
  const v = app.node.tryGetContext(key) as unknown;
  return typeof v === "string" && v !== "" ? v : undefined;
};
const alertEmail = ctx("alertEmail") ?? process.env["ALERT_EMAIL"] ?? undefined;
const webAssetPath = ctx("webAssetPath") ?? resolve(process.cwd(), "dist/web");
const douUrlTemplate = ctx("douUrlTemplate");
const reserved = ctx("reservedConcurrency");

for (const stage of ["preview", "prod"] as const satisfies readonly Stage[]) {
  new SiteStack(app, names(stage).stack, {
    env,
    stage,
    webAssetPath,
    ...(alertEmail ? { alertEmail } : {}),
    ...(douUrlTemplate ? { douUrlTemplate } : {}),
    ...(reserved && Number(reserved) > 0 ? { reservedConcurrency: Number(reserved) } : {}),
    ...(ctx(`headlessDispatch.${stage}`) ? { headlessDispatch: ctx(`headlessDispatch.${stage}`) === "true" } : {}),
  });
}

new GithubStack(app, `${PROJECT}-github`, {
  env,
  ...(ctx("githubOidcProviderArn") ? { oidcProviderArn: ctx("githubOidcProviderArn") as string } : {}),
});
