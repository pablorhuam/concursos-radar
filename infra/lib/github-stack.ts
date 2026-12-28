import { ArnFormat, CfnOutput, Duration, Stack, Tags, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import { names, PROJECT } from "./site-stack.js";

const ISSUER = "token.actions.githubusercontent.com";
const BOOTSTRAP_QUALIFIER = "hnb659fds";

/**
 * Prefix of the OIDC `sub` claim this repository emits. It uses GitHub's immutable subject format
 * `repo:OWNER@OWNER-ID/REPO@REPO-ID` (https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims),
 * not `repo:OWNER/REPO`. Confirm with:
 *   gh api repos/pablorhuam/concursos-radar/actions/oidc/customization/sub   (-> sub_claim_prefix)
 * The owner and repository ids are public (not secrets, and not AWS account ids). The legacy format is deliberately
 * NOT trusted: this repository never emits it, so accepting it would only widen the trust.
 */
export const REPOSITORY_SUB_PREFIX = "repo:pablorhuam@322740/concursos-radar@1514256415";

export interface GithubStackProps extends StackProps {
  /** ARN of an existing GitHub OIDC provider (context `githubOidcProviderArn`). When absent the provider is created. */
  oidcProviderArn?: string;
}

/**
 * Deployed once by the owner (before the workflows can run): the GitHub OIDC provider (or a reference to the
 * existing one) and two least-privilege roles. No account id appears here; every ARN is built from the deploy
 * environment.
 */
export class GithubStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubStackProps) {
    super(scope, id, props);
    Tags.of(this).add("Project", PROJECT);
    Tags.of(this).add("Stage", "shared");
    const provider = props.oidcProviderArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, "GithubOidc", props.oidcProviderArn)
      : new iam.OpenIdConnectProvider(this, "GithubOidc", { url: `https://${ISSUER}`, clientIds: ["sts.amazonaws.com"] });

    const aud = { [`${ISSUER}:aud`]: "sts.amazonaws.com" };
    // Exact match, no wildcard (a wildcard is only used where a branch pattern needs it: the preview role).
    const trustExact = (sub: string) =>
      new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, { StringEquals: { ...aud, [`${ISSUER}:sub`]: sub } });
    const trustLike = (subs: string[]) =>
      new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, { StringEquals: aud, StringLike: { [`${ISSUER}:sub`]: subs } });

    const preview = names("preview");
    const prod = names("prod");

    // Preview deploy role: feat/* branches and pull requests of this repository only. Pull requests from forks
    // get no OIDC token from GitHub, and the workflow also skips them.
    const previewRole = new iam.Role(this, "PreviewDeployRole", {
      roleName: `${PROJECT}-github-preview-deploy`,
      assumedBy: trustLike([`${REPOSITORY_SUB_PREFIX}:ref:refs/heads/feat/*`, `${REPOSITORY_SUB_PREFIX}:pull_request`]),
      maxSessionDuration: Duration.hours(1),
    });
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        // cdk deploy works through the bootstrap roles. Only the three the caller itself uses; never the
        // CloudFormation execution role or a wildcard. RESIDUAL RISK (SECURITY.md): the deploy role can still
        // hand any template to CloudFormation, which runs it with the bootstrap execution role.
        actions: ["sts:AssumeRole"],
        resources: ["deploy-role", "file-publishing-role", "lookup-role"].map((kind) =>
          this.formatArn({ service: "iam", region: "", resource: "role", resourceName: `cdk-${BOOTSTRAP_QUALIFIER}-${kind}-${this.account}-${this.region}` }),
        ),
      }),
    );
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents", "cloudformation:GetTemplate"],
        resources: [this.formatArn({ service: "cloudformation", resource: "stack", resourceName: `${preview.stack}/*` })],
      }),
    );
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [this.formatArn({ service: "ssm", resource: "parameter", resourceName: `cdk-bootstrap/${BOOTSTRAP_QUALIFIER}/version` })],
      }),
    );
    // Seeding sample data into the preview bucket (scripts/seed-sample.ts).
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [`arn:${this.partition}:s3:::${preview.stack}-*/*`],
      }),
    );
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [`arn:${this.partition}:s3:::${preview.stack}-*`],
      }),
    );

    // Headless collection role: only the default branch (workflow_dispatch and schedule both run on main and issue the
    // same `ref:refs/heads/main` subject). No extra workflow claim: `job_workflow_ref` is documented for reusable
    // workflows only and AWS condition-key support for it could not be confirmed, so it is not added. Only the inbox and the pipeline function, of the two stages
    // (preview is where real collection runs until the owner deploys production).
    const collectRole = new iam.Role(this, "CollectRole", {
      roleName: `${PROJECT}-github-collect`,
      assumedBy: trustExact(`${REPOSITORY_SUB_PREFIX}:ref:refs/heads/main`),
      maxSessionDuration: Duration.hours(1),
    });
    collectRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: [prod, preview].map((n) => `arn:${this.partition}:s3:::${n.stack}-*/inbox/*`),
      }),
    );
    collectRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["lambda:InvokeFunction"],
        resources: [prod, preview].map((n) => this.formatArn({ service: "lambda", resource: "function", resourceName: n.function, arnFormat: ArnFormat.COLON_RESOURCE_NAME })),
      }),
    );

    new CfnOutput(this, "PreviewDeployRoleArn", { value: previewRole.roleArn, description: "Value for the repository variable AWS_PREVIEW_ROLE_ARN" });
    new CfnOutput(this, "CollectRoleArn", { value: collectRole.roleArn, description: "Value for the repository variable AWS_COLLECT_ROLE_ARN" });
  }
}
