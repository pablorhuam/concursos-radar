import { Match } from "aws-cdk-lib/assertions";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { githubTemplate, siteTemplate, synthToDir } from "./helpers.js";

const FORBIDDEN_PREFIXES = ["AWS::WAFv2::", "AWS::EC2::NatGateway", "AWS::EC2::VPC", "AWS::RDS::", "AWS::ApiGateway::", "AWS::ApiGatewayV2::", "AWS::ElasticLoadBalancingV2::"];

describe.each(["preview", "prod"] as const)("site stack (%s)", (stage) => {
  const t = siteTemplate(stage);

  it("schedules the pipeline with rate(6 hours), enabled, with a dead-letter queue and a retry policy", () => {
    t.resourceCountIs("AWS::Scheduler::Schedule", 1);
    t.hasResourceProperties("AWS::Scheduler::Schedule", {
      ScheduleExpression: "rate(6 hours)",
      State: "ENABLED",
      FlexibleTimeWindow: { Mode: "OFF" },
      Target: Match.objectLike({
        Input: JSON.stringify({ mode: "collect" }),
        RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 3600 },
        DeadLetterConfig: { Arn: Match.anyValue() },
      }),
    });
  });

  it("runs the Lambda on arm64 Node 22, 256 MB, async failures to an SQS destination", () => {
    t.hasResourceProperties("AWS::Lambda::Function", {
      FunctionName: `concursos-radar-${stage}-pipeline`,
      Architectures: ["arm64"],
      Runtime: "nodejs22.x",
      MemorySize: 256,
    });
    t.resourceCountIs("AWS::Lambda::EventInvokeConfig", 1);
    t.hasResourceProperties("AWS::Lambda::EventInvokeConfig", { DestinationConfig: { OnFailure: { Destination: Match.anyValue() } } });
  });

  it("keeps Lambda logs for 14 days", () => {
    t.hasResourceProperties("AWS::Logs::LogGroup", { RetentionInDays: 14 });
  });

  it("has two dead-letter queues, each watched by an alarm", () => {
    t.resourceCountIs("AWS::SQS::Queue", 2);
    const alarms = Object.values(t.findResources("AWS::CloudWatch::Alarm"));
    const sqsAlarms = alarms.filter((a) => a.Properties.Namespace === "AWS/SQS" && a.Properties.MetricName === "ApproximateNumberOfMessagesVisible");
    expect(sqsAlarms).toHaveLength(2);
  });

  it("alarms on Lambda errors", () => {
    t.hasResourceProperties("AWS::CloudWatch::Alarm", { Namespace: "AWS/Lambda", MetricName: "Errors", Threshold: 1 });
  });

  it("alarms when there is no successful publish in 13 hours; missing data breaches", () => {
    t.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "ConcursosRadar",
      MetricName: "PublishSuccess",
      Period: 3600,
      EvaluationPeriods: 13,
      DatapointsToAlarm: 13,
      ComparisonOperator: "LessThanThreshold",
      Threshold: 1,
      TreatMissingData: "breaching",
    });
  });

  it("blocks all public access, encrypts with SSE-S3 and versions the bucket", () => {
    t.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] },
      VersioningConfiguration: { Status: "Enabled" },
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Prefix: "versions/", Status: "Enabled" }), Match.objectLike({ Prefix: "inbox/", Status: "Enabled" })]) },
    });
  });

  it("serves through CloudFront with OAC, PriceClass_100, security headers incl. CSP and 5 minute data cache", () => {
    t.resourceCountIs("AWS::CloudFront::OriginAccessControl", 1);
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        PriceClass: "PriceClass_100",
        DefaultRootObject: "index.html",
        CacheBehaviors: Match.arrayWith([Match.objectLike({ PathPattern: "editais.json" }), Match.objectLike({ PathPattern: "meta.json" })]),
      }),
    });
    t.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: { ContentSecurityPolicy: Match.stringLikeRegexp("^default-src 'self'"), Override: true },
          StrictTransportSecurity: Match.objectLike({ Override: true }),
          ContentTypeOptions: { Override: true },
          ReferrerPolicy: Match.objectLike({ Override: true }),
        }),
      }),
    });
    t.hasResourceProperties("AWS::CloudFront::CachePolicy", {
      CachePolicyConfig: Match.objectLike({ DefaultTTL: 300, MinTTL: 300, MaxTTL: 300 }),
    });
  });

  it("uses an on-demand table with TTL", () => {
    t.hasResourceProperties("AWS::DynamoDB::Table", { BillingMode: "PAY_PER_REQUEST", TimeToLiveSpecification: { AttributeName: "ttl", Enabled: true } });
  });

  it("does not deploy published data and does not prune", () => {
    t.hasResourceProperties("Custom::CDKBucketDeployment", { Exclude: Match.arrayWith(["editais.json", "meta.json"]), Prune: false });
  });

  it("has none of the forbidden resource types", () => {
    const types = Object.values(t.toJSON().Resources as Record<string, { Type: string }>).map((r) => r.Type);
    for (const type of types) expect(FORBIDDEN_PREFIXES.some((p) => type.startsWith(p)), type).toBe(false);
  });

  it("does not enable the DOU collector by default (robots.txt Disallow: /)", () => {
    const fns = Object.values(t.findResources("AWS::Lambda::Function")).filter((f) => f.Properties.FunctionName === `concursos-radar-${stage}-pipeline`);
    expect(fns).toHaveLength(1);
    expect(Object.keys(fns[0]?.Properties.Environment.Variables)).not.toContain("DOU_URL_TEMPLATE");
  });

  it("creates no budget, no e-mail subscription and no SSM parameter without ALERT_EMAIL", () => {
    t.resourceCountIs("AWS::Budgets::Budget", 0);
    t.resourceCountIs("AWS::SNS::Subscription", 0);
    t.resourceCountIs("AWS::SSM::Parameter", 0);
  });
});

describe("stage differences and options", () => {
  it("preview does not dispatch the headless workflow; prod reads the token by parameter NAME only", () => {
    const env = (t: ReturnType<typeof siteTemplate>, stage: string): Record<string, string> => {
      const fn = Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === `concursos-radar-${stage}-pipeline`);
      return fn?.Properties.Environment.Variables;
    };
    const preview = siteTemplate("preview");
    const prod = siteTemplate("prod");
    expect(env(preview, "preview")["GITHUB_REPOSITORY"]).toBeUndefined();
    expect(env(preview, "preview")["HEADLESS_TOKEN_PARAM"]).toBeUndefined();
    expect(env(prod, "prod")["GITHUB_REPOSITORY"]).toBe("pablorhuam/concursos-radar");
    expect(env(prod, "prod")["HEADLESS_TOKEN_PARAM"]).toBe("/concursos-radar/prod/github-dispatch-token");

    const ssmStatements = (t: ReturnType<typeof siteTemplate>) =>
      Object.values(t.findResources("AWS::IAM::Policy")).flatMap((p) => p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]).filter((s) => JSON.stringify(s.Action).includes("ssm:"));
    expect(ssmStatements(preview)).toHaveLength(0);
    const prodSsm = ssmStatements(prod);
    expect(prodSsm).toHaveLength(1);
    expect(prodSsm[0]?.Action).toBe("ssm:GetParameter");
    expect(JSON.stringify(prodSsm[0]?.Resource)).toContain("parameter/concursos-radar/prod/github-dispatch-token");
    expect(JSON.stringify(prodSsm[0]?.Resource)).not.toContain("*");
  });

  it("preview can opt in to dispatch", () => {
    const t = siteTemplate("preview", { headlessDispatch: true });
    const fn = Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === "concursos-radar-preview-pipeline");
    expect(fn?.Properties.Environment.Variables.HEADLESS_TOKEN_PARAM).toBe("/concursos-radar/preview/github-dispatch-token");
  });

  it("DOU is only enabled when the owner passes an authorized template", () => {
    const t = siteTemplate("prod", { douUrlTemplate: "https://example.invalid/{day}" });
    const fn = Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === "concursos-radar-prod-pipeline");
    expect(fn?.Properties.Environment.Variables.DOU_URL_TEMPLATE).toBe("https://example.invalid/{day}");
  });

  it("with an alert e-mail: subscription for both stages, USD 5 monthly budget only in prod", () => {
    const prod = siteTemplate("prod", { alertEmail: "dono@example.invalid" });
    prod.resourceCountIs("AWS::SNS::Subscription", 1);
    prod.hasResourceProperties("AWS::Budgets::Budget", {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 5, Unit: "USD" }, TimeUnit: "MONTHLY", BudgetType: "COST" }),
    });
    const preview = siteTemplate("preview", { alertEmail: "dono@example.invalid" });
    preview.resourceCountIs("AWS::SNS::Subscription", 1);
    preview.resourceCountIs("AWS::Budgets::Budget", 0);
  });

  it("does not reserve Lambda concurrency by default (accounts with quota 10 reject any reservation)", () => {
    for (const stage of ["preview", "prod"] as const) {
      const t = siteTemplate(stage);
      const fn = Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === `concursos-radar-${stage}-pipeline`);
      expect(fn).toBeDefined();
      expect(fn?.Properties.ReservedConcurrentExecutions).toBeUndefined();
    }
  });

  it("reserves concurrency only when reservedConcurrency is a positive number", () => {
    const pick = (t: ReturnType<typeof siteTemplate>) =>
      Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === "concursos-radar-preview-pipeline");
    expect(pick(siteTemplate("preview", { reservedConcurrency: 1 }))?.Properties.ReservedConcurrentExecutions).toBe(1);
    expect(pick(siteTemplate("preview", { reservedConcurrency: 0 }))?.Properties.ReservedConcurrentExecutions).toBeUndefined();
    expect(pick(siteTemplate("preview", { reservedConcurrency: -1 }))?.Properties.ReservedConcurrentExecutions).toBeUndefined();
  });

  it("lets the pipeline Lambda write and delete the lock item in the items table (PutItem and DeleteItem)", () => {
    const t = siteTemplate("preview");
    const policies = JSON.stringify(Object.values(t.findResources("AWS::IAM::Policy")));
    expect(policies).toContain("dynamodb:PutItem");
    expect(policies).toContain("dynamodb:DeleteItem");
  });

  it("prod retains data resources, preview destroys them", () => {
    siteTemplate("prod").hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Retain" });
    siteTemplate("preview").hasResource("AWS::DynamoDB::Table", { DeletionPolicy: "Delete" });
  });
});

describe("github stack", () => {
  it("creates the OIDC provider when no ARN is given, and references the existing one when given", () => {
    githubTemplate().resourceCountIs("Custom::AWSCDKOpenIdConnectProvider", 1);
    const given = githubTemplate({ oidcProviderArn: "arn:aws:iam::" + "0".repeat(12) + ":oidc-provider/token.actions.githubusercontent.com" });
    given.resourceCountIs("Custom::AWSCDKOpenIdConnectProvider", 0);
  });

  it("restricts trust to this repository: preview to branches and pull requests, collect to main", () => {
    const t = githubTemplate();
    const roles = Object.values(t.findResources("AWS::IAM::Role")).filter((r) => String(r.Properties.RoleName).startsWith("concursos-radar-github-"));
    const sub = (name: string) => {
      const r = roles.find((x) => x.Properties.RoleName === name);
      return r?.Properties.AssumeRolePolicyDocument.Statement[0].Condition.StringLike["token.actions.githubusercontent.com:sub"];
    };
    expect(sub("concursos-radar-github-preview-deploy")).toEqual(["repo:pablorhuam/concursos-radar:ref:refs/heads/*", "repo:pablorhuam/concursos-radar:pull_request"]);
    expect(sub("concursos-radar-github-collect")).toEqual(["repo:pablorhuam/concursos-radar:ref:refs/heads/main"]);
  });

  it("collect role can only put inbox objects and invoke the prod pipeline function", () => {
    const t = githubTemplate();
    const policies = Object.values(t.findResources("AWS::IAM::Policy"));
    const collect = policies.find((p) => JSON.stringify(p.Properties.Roles).includes("CollectRole"));
    const statements = collect?.Properties.PolicyDocument.Statement as { Action: string; Resource: unknown }[];
    expect(statements.map((s) => s.Action).sort()).toEqual(["lambda:InvokeFunction", "s3:PutObject"]);
    expect(JSON.stringify(statements.find((s) => s.Action === "s3:PutObject")?.Resource)).toContain("concursos-radar-prod-*/inbox/*");
    expect(JSON.stringify(statements.find((s) => s.Action === "lambda:InvokeFunction")?.Resource)).toContain("function:concursos-radar-prod-pipeline");
  });

  it("no policy grants Resource * or an admin action", () => {
    const t = githubTemplate();
    for (const p of Object.values(t.findResources("AWS::IAM::Policy"))) {
      for (const s of p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]) {
        expect(JSON.stringify(s.Resource)).not.toBe('"*"');
        expect(JSON.stringify(s.Action)).not.toContain('"*"');
      }
    }
  });
});

describe("synthesized app and the static IaC rule", () => {
  const script = join(import.meta.dirname, "../../scripts/check-iac-rules.mjs");
  const run = (target: string) => spawnSync(process.execPath, [script, target], { encoding: "utf8" });

  it("RED: the rule script fails on a fixture with every forbidden type and names each one", () => {
    const r = run(join(import.meta.dirname, "../fixtures/iac/forbidden.template.json"));
    expect(r.status).toBe(1);
    for (const type of ["AWS::WAFv2::WebACL", "AWS::EC2::NatGateway", "AWS::EC2::VPC", "AWS::RDS::DBInstance", "AWS::ApiGateway::RestApi", "AWS::ApiGatewayV2::Api", "AWS::ElasticLoadBalancingV2::LoadBalancer"]) {
      expect(r.stderr).toContain(type);
    }
  });

  it("GREEN: the rule script passes on the real synthesized stacks (preview, prod, github)", () => {
    const dir = synthToDir();
    expect(readdirSync(dir).filter((f) => f.endsWith(".template.json")).sort()).toEqual([
      "concursos-radar-github.template.json",
      "concursos-radar-preview.template.json",
      "concursos-radar-prod.template.json",
    ]);
    const r = run(dir);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("3 template(s) passed");
  });

  it("hardcodes no account id in any synthesized template and tags resources with Project and Stage", () => {
    const dir = synthToDir();
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".template.json"))) {
      expect(readFileSync(join(dir, f), "utf8"), f).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
    }
    const prod = JSON.parse(readFileSync(join(dir, "concursos-radar-prod.template.json"), "utf8")) as { Resources: Record<string, { Type: string; Properties?: { Tags?: { Key: string; Value: string }[] } }> };
    const bucket = Object.values(prod.Resources).find((r) => r.Type === "AWS::S3::Bucket");
    expect(bucket?.Properties?.Tags).toEqual(expect.arrayContaining([{ Key: "Project", Value: "concursos-radar" }, { Key: "Stage", Value: "prod" }]));
  });

  it("exits 2 when there is nothing to check (never a silent pass)", () => {
    const r = spawnSync(process.execPath, [script, join(import.meta.dirname, "../fixtures/empty-dir-does-not-exist")], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
  });
});
