import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from "aws-cdk-lib";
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
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export type Stage = "preview" | "prod";

export const PROJECT = "concursos-radar";
export const REPOSITORY = "pablorhuam/concursos-radar";

/** Names that other stacks, workflows and docs rely on. Derived only from the stage. */
export const names = (stage: Stage) => ({
  stack: `${PROJECT}-${stage}`,
  function: `${PROJECT}-${stage}-pipeline`,
  table: `${PROJECT}-${stage}-items`,
  schedule: `${PROJECT}-${stage}-every-6h`,
  tokenParam: `/${PROJECT}/${stage}/github-dispatch-token`,
});

export interface SiteStackProps extends StackProps {
  stage: Stage;
  /** Directory with the built static site (dist/web). Must exist at synth time. */
  webAssetPath: string;
  /** E-mail for alarm and budget notifications. Without it, the topic exists but has no subscriber. */
  alertEmail?: string;
  /** Let the pipeline dispatch the Kiro headless GitHub workflow. Default: prod only. */
  headlessDispatch?: boolean;
  /** Optional authorized DOU endpoint, must contain {day}. Off by default (robots.txt disallows the public site). */
  douUrlTemplate?: string;
  /**
   * Reserved concurrency of the pipeline Lambda. Off by default: accounts with the default quota of 10 cannot
   * reserve any (the unreserved pool must stay at 10 or more). Overlapping runs are prevented by a DynamoDB lock.
   * Only a positive number sets it.
   */
  reservedConcurrency?: number;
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
      defaultTtl: Duration.days(1),
      minTtl: Duration.hours(1),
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
    const publicKeys = [...new Set([...listKeys(props.webAssetPath), "editais.json", "meta.json"])];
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
      additionalBehaviors: { "editais.json": dataBehavior, "meta.json": dataBehavior },
      // With OAC a missing key answers 403. Show it as 404 and cache the error only briefly.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/index.html", ttl: Duration.seconds(10) },
        { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/index.html", ttl: Duration.seconds(10) },
      ],
    });

    // Static assets only. Published data (editais.json, meta.json) is never part of a deploy, so a
    // deploy cannot overwrite it; prune is off for the same reason.
    new s3deploy.BucketDeployment(this, "WebAssets", {
      sources: [s3deploy.Source.asset(props.webAssetPath)],
      destinationBucket: bucket,
      exclude: ["editais.json", "meta.json", "inbox/*", "versions/*"],
      prune: false,
      distribution,
      distributionPaths: ["/*"],
    });

    // ---------- Pipeline ----------
    const dlqProps: sqs.QueueProps = { retentionPeriod: Duration.days(14), enforceSSL: true, removalPolicy: removal };
    const scheduleDlq = new sqs.Queue(this, "ScheduleDlq", dlqProps);
    const failureDlq = new sqs.Queue(this, "LambdaFailureDlq", dlqProps);

    const dispatch = props.headlessDispatch ?? isProd;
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
    new CfnOutput(this, "DispatchTokenParameterName", { value: n.tokenParam });
  }
}
