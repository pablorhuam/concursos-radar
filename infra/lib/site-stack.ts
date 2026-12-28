import { Aws, CfnOutput, Duration, Fn, RemovalPolicy, Stack, Tags, type StackProps } from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cw from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as destinations from "aws-cdk-lib/aws-lambda-destinations";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type Stage = "preview" | "prod";

export interface WebCacheGroup {
  include: readonly string[];
  cacheControl: string;
}

/**
 * Cache-Control per kind of file in dist/web (see DESIGN.md, "Cache e versionamento").
 * - pages: always revalidated (ETag keeps it a cheap 304), so a deploy is visible on the next load. app.js and
 *   styles.css are no-cache shims that forward to the hashed files for pages an old client still has cached.
 * - hashed: content-hashed names, never change, cached for a year.
 * - icons: fixed names, so a moderate lifetime.
 */
export const WEB_CACHE_GROUPS = {
  pages: { include: ["index.html", "privacidade.html", "app.js", "styles.css"], cacheControl: "no-cache" },
  hashed: { include: ["app.*.js", "styles.*.css"], cacheControl: "public, max-age=31536000, immutable" },
  icons: { include: ["favicon.svg", "apple-touch-icon.png"], cacheControl: "public, max-age=86400" },
} as const satisfies Record<string, WebCacheGroup>;

export const PROJECT = "concursos-radar";
export const REPOSITORY = "pablorhuam/concursos-radar";

/** Names that other stacks, workflows and docs rely on. Derived only from the stage. */
export const names = (stage: Stage) => ({
  stack: `${PROJECT}-${stage}`,
  function: `${PROJECT}-${stage}-pipeline`,
  table: `${PROJECT}-${stage}-items`,
  schedule: `${PROJECT}-${stage}-every-6h`,
  tokenParam: `/${PROJECT}/${stage}/github-dispatch-token`,
  subscribersTable: `${PROJECT}-${stage}-subscribers`,
  apiFunction: `${PROJECT}-${stage}-api`,
  digestFunction: `${PROJECT}-${stage}-digest`,
  digestSchedule: `${PROJECT}-${stage}-subscriptions-digest`,
  /** Created by the stack (public URL of the site). Read by the API and digest Lambdas at runtime. */
  siteUrlParam: `/${PROJECT}/${stage}/site-url`,
  /** Created by the OWNER (SecureString or String, 32+ random characters). Required outside the sandbox. */
  pepperParam: `/${PROJECT}/${stage}/subscriptions-pepper`,
  /** Created by the OWNER. Read only when sending is enabled. */
  whatsappTokenParam: `/${PROJECT}/${stage}/whatsapp-token`,
});

export interface SiteStackProps extends StackProps {
  stage: Stage;
  /** Directory with the built static site (dist/web). Must exist at synth time. */
  webAssetPath: string;
  /** E-mail for alarm and budget notifications. Without it, the topic exists but has no subscriber. */
  alertEmail?: string;
  /**
   * Let the pipeline dispatch the Kiro headless GitHub workflow through the GitHub API (needs the owner's token in SSM).
   * Default: off in every stage, because collect-headless.yml schedules itself (cron) and needs no token in AWS.
   */
  headlessDispatch?: boolean;
  /** Optional authorized DOU endpoint, must contain {day}. Off by default (robots.txt disallows the public site). */
  douUrlTemplate?: string;
  /**
   * Reserved concurrency of the pipeline Lambda. Off by default: accounts with the default quota of 10 cannot
   * reserve any (the unreserved pool must stay at 10 or more). Overlapping runs are prevented by a DynamoDB lock.
   * Only a positive number sets it.
   */
  reservedConcurrency?: number;
  /**
   * Real sending of e-mail and WhatsApp. OFF unless this is exactly true, in every stage. Turning it on needs the owner's
   * approval and credentials (SES identity, WhatsApp token parameter and approved templates); IaC creates none of them.
   */
  sendingEnabled?: boolean;
  /** Required with sendingEnabled: the verified SES sender address (identity created by the owner). */
  emailFrom?: string;
  whatsappPhoneNumberId?: string;
  whatsappTemplateConfirm?: string;
  whatsappTemplateDigest?: string;
  /** Sandbox mode of the subscription API: tokens echoed, fake outbox readable. Default: preview only. Never allowed in prod. */
  subscriptionSandbox?: boolean;
}

/** Every file under dir as a bucket key (forward slashes). */
function listKeys(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(relative(dir, full).split("\\").join("/"));
    }
  };
  walk(dir);
  return out;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export class SiteStack extends Stack {
  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    const { stage } = props;
    const n = names(stage);
    Tags.of(this).add("Project", PROJECT);
    Tags.of(this).add("Stage", stage);
    const isProd = stage === "prod";
    const removal = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // ---------- Storage ----------
    const bucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: removal,
      autoDeleteObjects: !isProd,
      lifecycleRules: [
        { id: "expire-old-versions", noncurrentVersionExpiration: Duration.days(30), noncurrentVersionsToRetain: 3, abortIncompleteMultipartUploadAfter: Duration.days(1) },
        { id: "expire-published-versions", prefix: "versions/", expiration: Duration.days(30) },
        { id: "expire-inbox", prefix: "inbox/", expiration: Duration.days(7) },
      ],
    });

    const table = new dynamodb.Table(this, "ItemsTable", {
      tableName: n.table,
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      removalPolicy: removal,
    });

    const subscribers = new dynamodb.Table(this, "SubscribersTable", {
      tableName: n.subscribersTable,
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      // Point-in-time recovery stays off to keep the cost at zero; contacts are personal data and a restore
      // would resurrect unsubscribed people. Documented in DESIGN.md.
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
      removalPolicy: removal,
    });

    const sandbox = props.subscriptionSandbox ?? !isProd;
    if (sandbox && isProd) throw new Error("subscriptionSandbox must never be on in prod");
    const sending = props.sendingEnabled === true;
    if (sending && !(props.emailFrom && props.whatsappPhoneNumberId && props.whatsappTemplateConfirm && props.whatsappTemplateDigest)) {
      throw new Error("sendingEnabled requires emailFrom, whatsappPhoneNumberId, whatsappTemplateConfirm and whatsappTemplateDigest");
    }

    // ---------- Subscriptions (API behind CloudFront, scheduled digest) ----------
    // Failures of asynchronous digest invocations and of its schedule go to the same two dead-letter queues the
    // pipeline uses, which are already alarmed.
    const dlqProps: sqs.QueueProps = { retentionPeriod: Duration.days(14), enforceSSL: true, removalPolicy: removal };
    const scheduleDlq = new sqs.Queue(this, "ScheduleDlq", dlqProps);
    const failureDlq = new sqs.Queue(this, "LambdaFailureDlq", dlqProps);

    const siteUrlParamArn = this.formatArn({ service: "ssm", resource: "parameter", resourceName: n.siteUrlParam.slice(1) });
    const paramArn = (name: string) => this.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) });
    // Secret shared between CloudFront and the Function URL (auth NONE). A GUID that exists only in this stack's id:
    // unguessable from outside, never in git, and it needs no Secrets Manager (cost). See DESIGN.md for the residual risk.
    const originVerify = Fn.select(2, Fn.split("/", Aws.STACK_ID));
    const subscriptionEnv: Record<string, string> = {
      SUBSCRIBERS_TABLE: subscribers.tableName,
      SITE_URL_PARAM: n.siteUrlParam,
      SUBSCRIPTION_MODE: sandbox ? "sandbox" : "live",
      // Real sending is a deliberate, owner-approved switch. The default is the string "false" in every stage.
      SENDING_ENABLED: sending ? "true" : "false",
      // Without the owner-created pepper parameter only the sandbox may run (it keeps its own pepper in the table).
      ...(isProd || sending || !sandbox ? { PEPPER_PARAM: n.pepperParam } : {}),
      ...(sending
        ? {
            EMAIL_FROM: props.emailFrom as string,
            WHATSAPP_TOKEN_PARAM: n.whatsappTokenParam,
            WHATSAPP_PHONE_NUMBER_ID: props.whatsappPhoneNumberId as string,
            WHATSAPP_TEMPLATE_CONFIRM: props.whatsappTemplateConfirm as string,
            WHATSAPP_TEMPLATE_DIGEST: props.whatsappTemplateDigest as string,
          }
        : {}),
    };
    // Contact values are never logged by the code; 14 days of retention bounds even an accidental leak.
    const subscriptionFn = (id: string, name: string, entry: string, timeout: Duration, env: Record<string, string>) => {
      const logGroup = new logs.LogGroup(this, `${id}Logs`, { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
      const f = new NodejsFunction(this, id, {
        functionName: name,
        entry: fileURLToPath(new URL(entry, import.meta.url)),
        handler: "handler",
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout,
        logGroup,
        bundling: { minify: true, sourceMap: false, target: "node22" },
        environment: { ...subscriptionEnv, ...env },
      });
      subscribers.grantReadWriteData(f);
      // Least privilege: only the owner-named parameters this function needs.
      const params = [siteUrlParamArn, ...(subscriptionEnv["PEPPER_PARAM"] ? [paramArn(n.pepperParam)] : []), ...(sending ? [paramArn(n.whatsappTokenParam)] : [])];
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ["ssm:GetParameter"], resources: params }));
      if (sending) {
        const domain = (props.emailFrom as string).split("@")[1] ?? "";
        f.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: [this.formatArn({ service: "ses", resource: "identity", resourceName: domain })] }));
      }
      return f;
    };

    const apiFn = subscriptionFn("SubscriptionsApi", n.apiFunction, "../../src/subscriptions/lambda-api.ts", Duration.seconds(10), { ORIGIN_VERIFY: originVerify });
    const apiUrl = apiFn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    const digestFn = subscriptionFn("SubscriptionsDigest", n.digestFunction, "../../src/subscriptions/lambda-digest.ts", Duration.minutes(5), { SITE_BUCKET: bucket.bucketName });
    // The digest reads one object: the published list. Nothing else in the bucket.
    digestFn.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [bucket.arnForObjects("editais.json")] }));
    new lambda.EventInvokeConfig(this, "DigestInvokeConfig", { function: digestFn, retryAttempts: 1, onFailure: new destinations.SqsDestination(failureDlq) });

    // ---------- CloudFront ----------
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: CSP, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
      },
    });
    const assetsCache = new cloudfront.CachePolicy(this, "AssetsCache", {
      // minTtl 0: the origin's Cache-Control decides (no-cache for pages, a year for hashed assets). A positive minTtl
      // would make the edge keep an HTML page for that long even though the origin says no-cache.
      defaultTtl: Duration.days(1),
      minTtl: Duration.seconds(0),
      maxTtl: Duration.days(365),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });
    const dataCache = new cloudfront.CachePolicy(this, "DataCache", {
      defaultTtl: Duration.minutes(5),
      minTtl: Duration.minutes(5),
      maxTtl: Duration.minutes(5),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });
    const origin = origins.S3BucketOrigin.withOriginAccessControl(bucket);
    // The OAC policy allows GetObject on the whole bucket. CloudFront may only read what the site needs:
    // the built web assets plus the two published data files. inbox/, versions/ and any other prefix are denied.
    // Hashed names are matched by pattern so assets of the previous deploy keep working for pages in flight.
    const publicKeys = [...new Set([...listKeys(props.webAssetPath), ...WEB_CACHE_GROUPS.hashed.include, "editais.json", "meta.json"])];
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: "CloudFrontReadsOnlyPublicKeys",
        effect: iam.Effect.DENY,
        principals: [new iam.ServicePrincipal("cloudfront.amazonaws.com")],
        actions: ["s3:GetObject"],
        notResources: publicKeys.map((k) => bucket.arnForObjects(k)),
      }),
    );
    const dataBehavior: cloudfront.BehaviorOptions = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      cachePolicy: dataCache,
      responseHeadersPolicy: securityHeaders,
      compress: true,
    };
    // Same origin as the page, so the CSP keeps connect-src 'self' and there is no CORS. Never cached. Host is not
    // forwarded (a Function URL rejects a foreign Host); the viewer address is, for per-IP rate limiting.
    const apiRequestPolicy = new cloudfront.OriginRequestPolicy(this, "ApiOriginRequest", {
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList("CloudFront-Viewer-Address", "Origin", "Content-Type"),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.none(),
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: new origins.FunctionUrlOrigin(apiUrl, { customHeaders: { "x-origin-verify": originVerify } }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: apiRequestPolicy,
      responseHeadersPolicy: securityHeaders,
    };
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: `${PROJECT} ${stage}`,
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: assetsCache,
        responseHeadersPolicy: securityHeaders,
        compress: true,
      },
      additionalBehaviors: { "editais.json": dataBehavior, "meta.json": dataBehavior, "api/*": apiBehavior },
      // With OAC a missing key answers 403. Show it as 404 and cache the error only briefly.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/index.html", ttl: Duration.seconds(10) },
        { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/index.html", ttl: Duration.seconds(10) },
      ],
    });

    new ssm.StringParameter(this, "SiteUrlParam", {
      parameterName: n.siteUrlParam,
      description: "Public URL of the site, used for the links in messages and to check the browser Origin.",
      stringValue: `https://${distribution.distributionDomainName}`,
    });

    // Static assets only. Published data (editais.json, meta.json) is never part of a deploy, so a
    // deploy cannot overwrite it; prune is off for the same reason (and so older hashed assets stay for clients in flight).
    // One deployment per cache group, because S3 object metadata (Cache-Control) is what CloudFront and browsers see.
    // Order matters: hashed assets and icons first, the pages that reference them last, then the invalidation.
    const dataExcludes = ["editais.json", "meta.json", "inbox/*", "versions/*"];
    const deployGroup = (id: string, group: WebCacheGroup, extra: Partial<s3deploy.BucketDeploymentProps> = {}) =>
      new s3deploy.BucketDeployment(this, id, {
        sources: [s3deploy.Source.asset(props.webAssetPath)],
        destinationBucket: bucket,
        exclude: [...dataExcludes, "*"],
        include: [...group.include],
        cacheControl: [s3deploy.CacheControl.fromString(group.cacheControl)],
        prune: false,
        ...extra,
      });
    const hashed = deployGroup("WebAssets", WEB_CACHE_GROUPS.hashed);
    const icons = deployGroup("WebIcons", WEB_CACHE_GROUPS.icons);
    const pages = deployGroup("WebPages", WEB_CACHE_GROUPS.pages, { distribution, distributionPaths: ["/*"] });
    pages.node.addDependency(hashed, icons);

    // ---------- Pipeline ----------
    const dispatch = props.headlessDispatch === true;
    const logGroup = new logs.LogGroup(this, "PipelineLogs", {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const fn = new NodejsFunction(this, "Pipeline", {
      functionName: n.function,
      entry: fileURLToPath(new URL("../../src/pipeline/lambda.ts", import.meta.url)),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.minutes(5),
      logGroup,
      ...(props.reservedConcurrency !== undefined && props.reservedConcurrency > 0
        ? { reservedConcurrentExecutions: props.reservedConcurrency }
        : {}),
      onFailure: new destinations.SqsDestination(failureDlq),
      retryAttempts: 1,
      bundling: { minify: true, sourceMap: false, target: "node22" },
      environment: {
        SITE_BUCKET: bucket.bucketName,
        ITEMS_TABLE: table.tableName,
        // DOU_URL_TEMPLATE is deliberately absent unless the owner supplies an authorized endpoint.
        ...(props.douUrlTemplate ? { DOU_URL_TEMPLATE: props.douUrlTemplate } : {}),
        ...(dispatch ? { GITHUB_REPOSITORY: REPOSITORY, HEADLESS_TOKEN_PARAM: n.tokenParam } : {}),
      },
    });
    // Only the keys the pipeline uses: no access to the web assets, no wildcard actions.
    // ListBucket stays bucket-wide on purpose: without it S3 answers AccessDenied instead of NoSuchKey for a
    // missing key (empty bucket on the first run).
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [bucket.bucketArn] }));
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: ["editais.json", "meta.json", "versions/*", "inbox/*"].map((k) => bucket.arnForObjects(k)),
      }),
    );
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources: ["editais.json", "meta.json", "versions/*"].map((k) => bucket.arnForObjects(k)),
      }),
    );
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:DeleteObject"], resources: [bucket.arnForObjects("inbox/*")] }));
    table.grantReadWriteData(fn);
    if (dispatch) {
      // Read access to this one parameter name. IaC never creates or holds the token value.
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ssm:GetParameter"],
          resources: [this.formatArn({ service: "ssm", resource: "parameter", resourceName: n.tokenParam.slice(1) })],
        }),
      );
    }

    const schedulerRole = new iam.Role(this, "SchedulerRole", { assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com") });
    fn.grantInvoke(schedulerRole);
    scheduleDlq.grantSendMessages(schedulerRole);
    new scheduler.CfnSchedule(this, "Every6Hours", {
      name: n.schedule,
      description: "Runs the concursos pipeline every 6 hours",
      scheduleExpression: "rate(6 hours)",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: {
        arn: fn.functionArn,
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ mode: "collect" }),
        retryPolicy: { maximumRetryAttempts: 2, maximumEventAgeInSeconds: 3600 },
        deadLetterConfig: { arn: scheduleDlq.queueArn },
      },
    });

    digestFn.grantInvoke(schedulerRole);
    // 30 minutes after each 6-hourly pipeline slot, so a digest sees what the run just published. The pipeline schedule is untouched.
    new scheduler.CfnSchedule(this, "SubscriptionsDigestSchedule", {
      name: n.digestSchedule,
      description: "Sends the subscription digests (messages go to the FakeSender unless sending is enabled)",
      scheduleExpression: "cron(30 */6 * * ? *)",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: {
        arn: digestFn.functionArn,
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ mode: "digest" }),
        retryPolicy: { maximumRetryAttempts: 2, maximumEventAgeInSeconds: 3600 },
        deadLetterConfig: { arn: scheduleDlq.queueArn },
      },
    });

    // ---------- Alerts ----------
    const topic = new sns.Topic(this, "AlertTopic", { enforceSSL: true });
    if (props.alertEmail) topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
    const notify = new cwActions.SnsAction(topic);
    const alarmOf = (alarm: cw.Alarm) => {
      alarm.addAlarmAction(notify);
      return alarm;
    };
    for (const [id, q] of [["ScheduleDlqNotEmpty", scheduleDlq], ["LambdaFailureDlqNotEmpty", failureDlq]] as const) {
      alarmOf(
        new cw.Alarm(this, id, {
          metric: q.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: "Maximum" }),
          threshold: 1,
          evaluationPeriods: 1,
          comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: cw.TreatMissingData.NOT_BREACHING,
          alarmDescription: "Messages are waiting in a dead-letter queue: a scheduled or asynchronous run failed.",
        }),
      );
    }
    alarmOf(
      new cw.Alarm(this, "LambdaErrors", {
        metric: fn.metricErrors({ period: Duration.hours(1), statistic: "Sum" }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
        alarmDescription: "The pipeline Lambda reported an error.",
      }),
    );
    for (const [id, f, what] of [["ApiErrors", apiFn, "The subscriptions API Lambda reported an error."], ["DigestErrors", digestFn, "The subscriptions digest Lambda reported an error."]] as const) {
      alarmOf(
        new cw.Alarm(this, id, {
          metric: f.metricErrors({ period: Duration.hours(1), statistic: "Sum" }),
          threshold: 1,
          evaluationPeriods: 1,
          comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: cw.TreatMissingData.NOT_BREACHING,
          alarmDescription: what,
        }),
      );
    }
    // The Lambda logs one PublishSuccess datapoint (embedded metric format) per published run.
    // Missing data counts as breaching, so silence for 13 hours (two missed 6-hour runs) alarms.
    alarmOf(
      new cw.Alarm(this, "NoSuccessIn13h", {
        metric: new cw.Metric({ namespace: "ConcursosRadar", metricName: "PublishSuccess", statistic: "Sum", period: Duration.hours(1) }),
        threshold: 1,
        evaluationPeriods: 13,
        datapointsToAlarm: 13,
        comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cw.TreatMissingData.BREACHING,
        alarmDescription: "No successful publish in the last 13 hours.",
      }),
    );

    if (isProd && props.alertEmail) {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetName: `${PROJECT}-monthly-usd-5`,
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: 5, unit: "USD" },
        },
        notificationsWithSubscribers: [
          { threshold: 80, type: "ACTUAL" },
          { threshold: 100, type: "FORECASTED" },
        ].map((x) => ({
          notification: { notificationType: x.type, comparisonOperator: "GREATER_THAN", threshold: x.threshold, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.alertEmail as string }],
        })),
      });
    }

    new CfnOutput(this, "SiteUrl", { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, "SiteBucketName", { value: bucket.bucketName });
    new CfnOutput(this, "PipelineFunctionName", { value: fn.functionName });
    new CfnOutput(this, "SubscriptionsApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "SubscriptionsDigestFunctionName", { value: digestFn.functionName });
    new CfnOutput(this, "SubscribersTableName", { value: subscribers.tableName });
    new CfnOutput(this, "DispatchTokenParameterName", { value: n.tokenParam });
  }
}
