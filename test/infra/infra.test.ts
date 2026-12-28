import { Match } from "aws-cdk-lib/assertions";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeWebDir, githubTemplate, siteTemplate, synthToDir } from "./helpers.js";

const FORBIDDEN_PREFIXES = ["AWS::WAFv2::", "AWS::EC2::NatGateway", "AWS::EC2::VPC", "AWS::RDS::", "AWS::ApiGateway::", "AWS::ApiGatewayV2::", "AWS::ElasticLoadBalancingV2::"];

describe.each(["preview", "prod"] as const)("site stack (%s)", (stage) => {
  const t = siteTemplate(stage);

  it("schedules the pipeline with rate(6 hours), enabled, with a dead-letter queue and a retry policy", () => {
    // Two schedules: the pipeline (this test) and the subscriptions digest (own tests below).
    t.resourceCountIs("AWS::Scheduler::Schedule", 2);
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
    // One for the pipeline, one for the digest (both fail into the same alarmed SQS queue).
    t.resourceCountIs("AWS::Lambda::EventInvokeConfig", 2);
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

  it("creates no budget and no e-mail subscription without ALERT_EMAIL; the only SSM parameter is the public site URL (no secret value in IaC)", () => {
    t.resourceCountIs("AWS::Budgets::Budget", 0);
    t.resourceCountIs("AWS::SNS::Subscription", 0);
    t.resourceCountIs("AWS::SSM::Parameter", 1);
    t.hasResourceProperties("AWS::SSM::Parameter", { Name: `/concursos-radar/${stage}/site-url`, Type: "String" });
  });
});

describe("stage differences and options", () => {
  it("no stage dispatches the headless workflow by default (no GitHub token in AWS); opting in reads the token by parameter NAME only", () => {
    const env = (t: ReturnType<typeof siteTemplate>, stage: string): Record<string, string> => {
      const fn = Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === `concursos-radar-${stage}-pipeline`);
      return fn?.Properties.Environment.Variables;
    };
    const ssmStatements = (t: ReturnType<typeof siteTemplate>) =>
      Object.values(t.findResources("AWS::IAM::Policy")).filter((p) => JSON.stringify(p.Properties.Roles).includes("PipelineServiceRole")).flatMap((p) => p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]).filter((s) => JSON.stringify(s.Action).includes("ssm:"));
    for (const stage of ["preview", "prod"] as const) {
      const t = siteTemplate(stage);
      expect(env(t, stage)["GITHUB_REPOSITORY"], stage).toBeUndefined();
      expect(env(t, stage)["HEADLESS_TOKEN_PARAM"], stage).toBeUndefined();
      expect(ssmStatements(t), stage).toHaveLength(0);
    }
    const prod = siteTemplate("prod", { headlessDispatch: true });
    expect(env(prod, "prod")["GITHUB_REPOSITORY"]).toBe("pablorhuam/concursos-radar");
    expect(env(prod, "prod")["HEADLESS_TOKEN_PARAM"]).toBe("/concursos-radar/prod/github-dispatch-token");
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

  it("restricts trust to this repository: preview to feat/* branches and pull requests, collect to main", () => {
    const t = githubTemplate();
    const roles = Object.values(t.findResources("AWS::IAM::Role")).filter((r) => String(r.Properties.RoleName).startsWith("concursos-radar-github-"));
    const sub = (name: string) => {
      const r = roles.find((x) => x.Properties.RoleName === name);
      return r?.Properties.AssumeRolePolicyDocument.Statement[0].Condition.StringLike["token.actions.githubusercontent.com:sub"];
    };
    expect(sub("concursos-radar-github-preview-deploy")).toEqual(["repo:pablorhuam/concursos-radar:ref:refs/heads/feat/*", "repo:pablorhuam/concursos-radar:pull_request"]);
    expect(sub("concursos-radar-github-collect")).toEqual(["repo:pablorhuam/concursos-radar:ref:refs/heads/main"]);
  });

  it("collect role can only put inbox objects and invoke the pipeline function, of the prod and preview stages", () => {
    const t = githubTemplate();
    const policies = Object.values(t.findResources("AWS::IAM::Policy"));
    const collect = policies.find((p) => JSON.stringify(p.Properties.Roles).includes("CollectRole"));
    const statements = collect?.Properties.PolicyDocument.Statement as { Action: string; Resource: unknown }[];
    expect(statements.map((s) => s.Action).sort()).toEqual(["lambda:InvokeFunction", "s3:PutObject"]);
    const put = JSON.stringify(statements.find((s) => s.Action === "s3:PutObject")?.Resource);
    const invoke = JSON.stringify(statements.find((s) => s.Action === "lambda:InvokeFunction")?.Resource);
    for (const stage of ["prod", "preview"]) {
      expect(put).toContain(`concursos-radar-${stage}-*/inbox/*`);
      expect(invoke).toContain(`function:concursos-radar-${stage}-pipeline`);
    }
    expect(put.match(/inbox\/\*/g)).toHaveLength(2);
    expect((statements.find((s) => s.Action === "lambda:InvokeFunction")?.Resource as unknown[]).length).toBe(2);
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

describe("review fix: what CloudFront can read from the bucket", () => {
  type Stmt = { Effect: string; Principal?: { Service?: string }; Action: string | string[]; Resource?: unknown; NotResource?: unknown };
  /** Key part of a bucket object ARN resolved by CDK: the last string of the Fn::Join ("/key"), or "" for the bucket itself. */
  const keyOf = (arn: unknown): string => {
    const join = (arn as { "Fn::Join"?: [string, unknown[]] })["Fn::Join"];
    const last = join ? join[1][join[1].length - 1] : undefined;
    return typeof last === "string" && last.startsWith("/") ? last.slice(1) : "";
  };
  const glob = (pattern: string, key: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(key);
  const asList = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

  /** Minimal S3 policy evaluation for the CloudFront service principal and s3:GetObject: explicit deny wins. */
  function cloudFrontCanGet(stage: "preview" | "prod", webDir: string, key: string): boolean {
    const t = siteTemplate(stage, { webAssetPath: webDir });
    const policy = Object.values(t.findResources("AWS::S3::BucketPolicy"))[0]!.Properties.PolicyDocument.Statement as Stmt[];
    const forCf = policy.filter((s) => s.Principal?.Service === "cloudfront.amazonaws.com" && asList(s.Action).includes("s3:GetObject"));
    const denied = forCf.some(
      (s) =>
        s.Effect === "Deny" &&
        (s.NotResource !== undefined ? !asList(s.NotResource).some((r) => glob(keyOf(r), key)) : asList(s.Resource).some((r) => glob(keyOf(r), key))),
    );
    const allowed = forCf.some((s) => s.Effect === "Allow" && asList(s.Resource).some((r) => glob(keyOf(r), key)));
    return allowed && !denied;
  }

  const webDir = (() => {
    const dir = fakeWebDir();
    for (const f of ["app.js", "styles.css", "favicon.svg", "apple-touch-icon.png"]) writeFileSync(join(dir, f), "x");
    mkdirSync(join(dir, "img"));
    writeFileSync(join(dir, "img", "a.png"), "x");
    return dir;
  })();

  it.each(["preview", "prod"] as const)("%s: CloudFront reads the web assets and editais.json/meta.json only", (stage) => {
    for (const ok of ["index.html", "app.js", "styles.css", "favicon.svg", "apple-touch-icon.png", "img/a.png", "editais.json", "meta.json", "app.0123456789.js", "styles.abcdef0123.css"]) {
      expect(cloudFrontCanGet(stage, webDir, ok), ok).toBe(true);
    }
    for (const no of ["inbox/editais-20250101T000000Z.json", "inbox/classify-1.json", "versions/2025-06-15T15-00-00-000Z/editais.json", "versions/x/meta.json", "other/secret.json", "editais.json.bak", "img/b.png", "app.0123456789.js.map", "app.js/x"]) {
      expect(cloudFrontCanGet(stage, webDir, no), no).toBe(false);
    }
  });

  it("the Lambda role is scoped to the keys it uses, never to the whole bucket", () => {
    for (const stage of ["preview", "prod"] as const) {
      const t = siteTemplate(stage);
      const fnPolicy = Object.values(t.findResources("AWS::IAM::Policy")).find((p) => JSON.stringify(p.Properties.Roles).includes("PipelineServiceRole"));
      const s3 = (fnPolicy?.Properties.PolicyDocument.Statement as Stmt[]).filter((x) => JSON.stringify(x.Action).includes("s3:"));
      expect(s3.length).toBeGreaterThan(0);
      for (const st of s3) {
        for (const r of asList(st.Resource)) expect(["", "editais.json", "meta.json", "versions/*", "inbox/*"], JSON.stringify(st)).toContain(keyOf(r));
        // No wildcard actions and no bucket-wide object access.
        expect(JSON.stringify(st.Action)).not.toMatch(/s3:\*|GetObject\*|List\*|Get\*|PutObject\*|DeleteObject\*|Abort\*/);
      }
      const keysFor = (action: string) => s3.filter((x) => asList(x.Action).includes(action)).flatMap((x) => asList(x.Resource).map(keyOf)).sort();
      expect(keysFor("s3:PutObject")).toEqual(["editais.json", "meta.json", "versions/*"]);
      expect(keysFor("s3:DeleteObject")).toEqual(["inbox/*"]);
      expect(keysFor("s3:GetObject")).toEqual(["editais.json", "inbox/*", "meta.json", "versions/*"]);
      // Needed so a missing key answers NoSuchKey instead of AccessDenied (first run, empty bucket).
      expect(keysFor("s3:ListBucket")).toEqual([""]);
    }
  });
});

describe("review fix: preview role cannot reach account admin through CDK bootstrap roles", () => {
  it("assumes only the deploy, file-publishing and lookup bootstrap roles, never the CloudFormation execution role or a wildcard role", () => {
    const t = githubTemplate();
    const policy = Object.values(t.findResources("AWS::IAM::Policy")).find((p) => JSON.stringify(p.Properties.Roles).includes("PreviewDeployRole"));
    const statements = policy?.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[];
    const assume = statements.filter((s) => JSON.stringify(s.Action).includes("sts:AssumeRole"));
    expect(assume).toHaveLength(1);
    const resources = JSON.stringify(assume[0]?.Resource);
    for (const r of ["deploy-role", "file-publishing-role", "lookup-role"]) expect(resources).toContain(`cdk-hnb659fds-${r}-`);
    expect(resources).not.toContain("cfn-exec");
    expect(resources).not.toContain("image-publishing");
    expect(resources).not.toMatch(/cdk-hnb659fds-\*/);
    expect(resources).not.toContain("role-*");
  });

  it("no other role in the github stack may assume CDK bootstrap roles", () => {
    const t = githubTemplate();
    for (const p of Object.values(t.findResources("AWS::IAM::Policy"))) {
      if (JSON.stringify(p.Properties.Roles).includes("PreviewDeployRole")) continue;
      expect(JSON.stringify(p.Properties.PolicyDocument)).not.toContain("sts:AssumeRole");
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
