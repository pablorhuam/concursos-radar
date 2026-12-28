import { Match } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { siteTemplate } from "./helpers.js";

type T = ReturnType<typeof siteTemplate>;
type Stmt = { Effect: string; Action: string | string[]; Resource?: unknown };
const asList = <X>(x: X | X[] | undefined): X[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const fnByName = (t: T, name: string) => Object.values(t.findResources("AWS::Lambda::Function")).find((f) => f.Properties.FunctionName === name);
const rolePolicy = (t: T, roleFragment: string): Stmt[] =>
  Object.values(t.findResources("AWS::IAM::Policy"))
    .filter((p) => JSON.stringify(p.Properties.Roles).includes(roleFragment))
    .flatMap((p) => p.Properties.PolicyDocument.Statement as Stmt[]);

describe.each(["preview", "prod"] as const)("subscriptions infra (%s)", (stage) => {
  const t = siteTemplate(stage);
  const api = `concursos-radar-${stage}-api`;
  const digest = `concursos-radar-${stage}-digest`;

  it("has an on-demand subscribers table with pk/sk and TTL, and no point-in-time recovery", () => {
    t.hasResourceProperties("AWS::DynamoDB::Table", {
      TableName: `concursos-radar-${stage}-subscribers`,
      BillingMode: "PAY_PER_REQUEST",
      KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }, { AttributeName: "sk", KeyType: "RANGE" }],
      TimeToLiveSpecification: { AttributeName: "ttl", Enabled: true },
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: false },
    });
  });

  it("routes CloudFront /api/* to the Function URL: all methods, never cached, HTTPS only, same distribution", () => {
    t.hasResourceProperties("AWS::CloudFront::Distribution", {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: "api/*",
            AllowedMethods: ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "POST", "DELETE"],
            CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad", // managed CachingDisabled
            ViewerProtocolPolicy: "https-only",
          }),
        ]),
      }),
    });
  });

  it("forwards the viewer address, Origin and Content-Type, all query strings, no cookies, and not Host", () => {
    t.hasResourceProperties("AWS::CloudFront::OriginRequestPolicy", {
      OriginRequestPolicyConfig: Match.objectLike({
        HeadersConfig: { HeaderBehavior: "whitelist", Headers: ["CloudFront-Viewer-Address", "Origin", "Content-Type"] },
        QueryStringsConfig: { QueryStringBehavior: "all" },
        CookiesConfig: { CookieBehavior: "none" },
      }),
    });
  });

  it("uses a Function URL with auth NONE guarded by the x-origin-verify header, with the same value in the Lambda", () => {
    t.hasResourceProperties("AWS::Lambda::Url", { AuthType: "NONE" });
    t.resourceCountIs("AWS::Lambda::Url", 1);
    const dist = Object.values(t.findResources("AWS::CloudFront::Distribution"))[0]!.Properties.DistributionConfig;
    const origin = (dist.Origins as { OriginCustomHeaders?: { HeaderName: string; HeaderValue: unknown }[] }[]).find((o) => o.OriginCustomHeaders);
    expect(origin?.OriginCustomHeaders?.[0]?.HeaderName).toBe("x-origin-verify");
    expect(JSON.stringify(origin?.OriginCustomHeaders?.[0]?.HeaderValue)).toEqual(JSON.stringify(fnByName(t, api)?.Properties.Environment.Variables.ORIGIN_VERIFY));
    expect(JSON.stringify(origin?.OriginCustomHeaders?.[0]?.HeaderValue)).toContain("AWS::StackId");
    // Not a literal: no secret value is committed in the template source.
    expect(typeof origin?.OriginCustomHeaders?.[0]?.HeaderValue).toBe("object");
  });

  it("keeps the browser same-origin: the CSP still says connect-src 'self' and form-action 'none'", () => {
    t.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({ ContentSecurityPolicy: { ContentSecurityPolicy: Match.stringLikeRegexp("connect-src 'self'; .*form-action 'none'"), Override: true } }),
      }),
    });
  });

  it("sending is OFF by default in every stage: SENDING_ENABLED=false, no SES or WhatsApp permission or parameter", () => {
    for (const name of [api, digest]) {
      const env = fnByName(t, name)?.Properties.Environment.Variables as Record<string, string>;
      expect(env["SENDING_ENABLED"], name).toBe("false");
      for (const k of ["EMAIL_FROM", "WHATSAPP_TOKEN_PARAM", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_TEMPLATE_CONFIRM", "WHATSAPP_TEMPLATE_DIGEST"]) expect(env[k], `${name} ${k}`).toBeUndefined();
    }
    expect(JSON.stringify(t.toJSON())).not.toMatch(/ses:|"AWS::SES::|whatsapp-token/);
  });

  it("sandbox only in preview; prod is live and reads the owner-created pepper by NAME", () => {
    const env = fnByName(t, api)?.Properties.Environment.Variables as Record<string, string>;
    expect(env["SUBSCRIPTION_MODE"]).toBe(stage === "preview" ? "sandbox" : "live");
    expect(env["PEPPER_PARAM"]).toBe(stage === "prod" ? "/concursos-radar/prod/subscriptions-pepper" : undefined);
    expect(env["SITE_URL_PARAM"]).toBe(`/concursos-radar/${stage}/site-url`);
    expect(JSON.stringify(env)).not.toMatch(/[A-Za-z0-9+/]{40,}={0,2}"/); // no embedded secret-looking value
  });

  it("runs both Lambdas on arm64 Node 22 with 256 MB and the specified timeouts", () => {
    for (const [name, timeout] of [[api, 10], [digest, 300]] as const) {
      const p = fnByName(t, name)?.Properties;
      expect(p).toMatchObject({ Architectures: ["arm64"], Runtime: "nodejs22.x", MemorySize: 256, Timeout: timeout });
    }
  });

  it("schedules the digest 30 minutes after each pipeline slot with a DLQ and retry policy, leaving the pipeline schedule alone", () => {
    t.hasResourceProperties("AWS::Scheduler::Schedule", {
      Name: `concursos-radar-${stage}-subscriptions-digest`,
      ScheduleExpression: "cron(30 */6 * * ? *)",
      State: "ENABLED",
      Target: Match.objectLike({ DeadLetterConfig: { Arn: Match.anyValue() }, RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 3600 } }),
    });
    t.hasResourceProperties("AWS::Scheduler::Schedule", { Name: `concursos-radar-${stage}-every-6h`, ScheduleExpression: "rate(6 hours)" });
  });

  it("alarms on errors of both new Lambdas and keeps the two DLQs alarmed", () => {
    const alarms = Object.values(t.findResources("AWS::CloudWatch::Alarm")).map((a) => a.Properties);
    for (const name of [api, digest]) {
      expect(alarms.some((a) => a.Namespace === "AWS/Lambda" && a.MetricName === "Errors" && JSON.stringify(a.Dimensions).includes(name === api ? "SubscriptionsApi" : "SubscriptionsDigest")), name).toBe(true);
    }
    t.resourceCountIs("AWS::SQS::Queue", 2);
  });

  it("IAM is least privilege: the digest reads only editais.json, nothing has a wildcard action or Resource *, SSM reads are named parameters", () => {
    for (const [name, role] of [[api, "SubscriptionsApiServiceRole"], [digest, "SubscriptionsDigestServiceRole"]] as const) {
      const stmts = rolePolicy(t, role);
      expect(stmts.length, name).toBeGreaterThan(0);
      for (const s of stmts) {
        expect(JSON.stringify(s.Action), name).not.toMatch(/"\*"|:\*/);
        expect(JSON.stringify(s.Resource), name).not.toBe('"*"');
        expect(JSON.stringify(s.Action)).not.toMatch(/s3:Put|s3:Delete|ses:|ssm:Put|ssm:Delete/);
      }
      const ssm = stmts.filter((s) => JSON.stringify(s.Action).includes("ssm:"));
      expect(ssm).toHaveLength(1);
      expect(asList(ssm[0]?.Action)).toEqual(["ssm:GetParameter"]);
      expect(JSON.stringify(ssm[0]?.Resource)).toContain(`parameter/concursos-radar/${stage}/site-url`);
      expect(JSON.stringify(ssm[0]?.Resource)).not.toContain("whatsapp");
      // The table access never reaches the items table.
      const ddb = JSON.stringify(stmts.filter((s) => JSON.stringify(s.Action).includes("dynamodb:")).map((s) => s.Resource));
      expect(ddb).toContain("SubscribersTable");
      expect(ddb).not.toContain("ItemsTable");
    }
    const digestS3 = rolePolicy(t, "SubscriptionsDigestServiceRole").filter((s) => JSON.stringify(s.Action).includes("s3:"));
    expect(digestS3).toHaveLength(1);
    expect(asList(digestS3[0]?.Action)).toEqual(["s3:GetObject"]);
    expect(JSON.stringify(digestS3[0]?.Resource)).toMatch(/"\/editais\.json"/);
    expect(rolePolicy(t, "SubscriptionsApiServiceRole").some((s) => JSON.stringify(s.Action).includes("s3:"))).toBe(false);
  });

  it("the pipeline role gains nothing: it cannot touch the subscribers table", () => {
    const ddb = JSON.stringify(rolePolicy(t, "PipelineServiceRole").filter((s) => JSON.stringify(s.Action).includes("dynamodb:")).map((s) => s.Resource));
    expect(ddb).not.toContain("SubscribersTable");
  });

  it("keeps Lambda logs 14 days and exposes the site URL as a plain String parameter", () => {
    const groups = Object.values(t.findResources("AWS::Logs::LogGroup"));
    expect(groups).toHaveLength(3);
    for (const g of groups) expect(g.Properties.RetentionInDays).toBe(14);
    t.hasResourceProperties("AWS::SSM::Parameter", { Name: `/concursos-radar/${stage}/site-url`, Type: "String" });
  });

  it("retains subscriber data in prod and destroys it in preview", () => {
    const table = Object.values(t.findResources("AWS::DynamoDB::Table", { Properties: { TableName: `concursos-radar-${stage}-subscribers` } }))[0];
    expect(table?.DeletionPolicy).toBe(stage === "prod" ? "Retain" : "Delete");
  });
});

describe("subscription options", () => {
  it("sandbox can never be turned on in prod", () => {
    expect(() => siteTemplate("prod", { subscriptionSandbox: true })).toThrow(/never be on in prod/);
  });
  it("turning sending on needs every sender parameter, and then adds only SES SendEmail on the sender domain and the token parameter", () => {
    expect(() => siteTemplate("preview", { sendingEnabled: true })).toThrow(/requires/);
    const t = siteTemplate("preview", {
      sendingEnabled: true,
      emailFrom: "radar@exemplo.invalid",
      whatsappPhoneNumberId: "000000000000001",
      whatsappTemplateConfirm: "confirmacao_teste",
      whatsappTemplateDigest: "resumo_teste",
    });
    const env = fnByName(t, "concursos-radar-preview-digest")?.Properties.Environment.Variables as Record<string, string>;
    expect(env["SENDING_ENABLED"]).toBe("true");
    expect(env["WHATSAPP_TOKEN_PARAM"]).toBe("/concursos-radar/preview/whatsapp-token");
    const stmts = rolePolicy(t, "SubscriptionsDigestServiceRole");
    const ses = stmts.filter((s) => JSON.stringify(s.Action).includes("ses:"));
    expect(ses).toHaveLength(1);
    expect(asList(ses[0]?.Action)).toEqual(["ses:SendEmail"]);
    expect(JSON.stringify(ses[0]?.Resource)).toContain("identity/exemplo.invalid");
    expect(JSON.stringify(stmts)).toContain("parameter/concursos-radar/preview/whatsapp-token");
  });
});
