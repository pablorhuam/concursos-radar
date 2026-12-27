import { ArnFormat, CfnOutput, Duration, Stack, Tags, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import { names, PROJECT, REPOSITORY } from "./site-stack.js";

const ISSUER = "token.actions.githubusercontent.com";
const BOOTSTRAP_QUALIFIER = "hnb659fds";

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

    const trust = (subs: string[]) =>
      new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: { [`${ISSUER}:aud`]: "sts.amazonaws.com" },
        StringLike: { [`${ISSUER}:sub`]: subs },
      });

    const preview = names("preview");
    const prod = names("prod");

    // Preview deploy role: branches and pull requests of this repository only.
    const previewRole = new iam.Role(this, "PreviewDeployRole", {
      roleName: `${PROJECT}-github-preview-deploy`,
      assumedBy: trust([`repo:${REPOSITORY}:ref:refs/heads/*`, `repo:${REPOSITORY}:pull_request`]),
      maxSessionDuration: Duration.hours(1),
    });
    previewRole.addToPolicy(
      new iam.PolicyStatement({
        // cdk deploy works through the bootstrap roles; they do the CloudFormation work.
        actions: ["sts:AssumeRole"],
        resources: [this.formatArn({ service: "iam", region: "", resource: "role", resourceName: `cdk-${BOOTSTRAP_QUALIFIER}-*-role-${this.account}-${this.region}` })],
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

    // Headless collection role: only the default branch, only the inbox and the pipeline function.
    const collectRole = new iam.Role(this, "CollectRole", {
      roleName: `${PROJECT}-github-collect`,
      assumedBy: trust([`repo:${REPOSITORY}:ref:refs/heads/main`]),
      maxSessionDuration: Duration.hours(1),
    });
    collectRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: [`arn:${this.partition}:s3:::${prod.stack}-*/inbox/*`],
      }),
    );
    collectRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["lambda:InvokeFunction"],
        resources: [this.formatArn({ service: "lambda", resource: "function", resourceName: prod.function, arnFormat: ArnFormat.COLON_RESOURCE_NAME })],
      }),
    );

    new CfnOutput(this, "PreviewDeployRoleArn", { value: previewRole.roleArn, description: "Value for the repository variable AWS_PREVIEW_ROLE_ARN" });
    new CfnOutput(this, "CollectRoleArn", { value: collectRole.roleArn, description: "Value for the repository variable AWS_COLLECT_ROLE_ARN" });
  }
}
