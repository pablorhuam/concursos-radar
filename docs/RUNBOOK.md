# Runbook

Operational steps for deploying and running concursos-radar. Region is always us-east-1. No account id, ARN or secret value is stored in this repository; the commands below read them from your AWS session or from stack outputs.

## 1. Names

| Kind | Name |
|---|---|
| Preview stack | `concursos-radar-preview` |
| Production stack | `concursos-radar-prod` |
| Shared stack (OIDC provider and the two GitHub roles) | `concursos-radar-github` |
| Pipeline Lambda | `concursos-radar-<stage>-pipeline` |
| DynamoDB table | `concursos-radar-<stage>-items` |
| EventBridge Scheduler schedule | `concursos-radar-<stage>-every-6h`, `rate(6 hours)` |
| Preview deploy role | `concursos-radar-github-preview-deploy` |
| Collect role | `concursos-radar-github-collect` |
| Budget (prod, only with alert e-mail) | `concursos-radar-monthly-usd-5` |
| Custom metric | namespace `ConcursosRadar`, name `PublishSuccess` |
| Stack outputs | `SiteUrl`, `SiteBucketName`, `PipelineFunctionName`, `DispatchTokenParameterName`; shared stack: `PreviewDeployRoleArn`, `CollectRoleArn` |

## 2. GitHub secrets, variables and SSM parameter (exact names)

Check each name one by one against the repository settings before running a workflow. A name that differs by one character makes the workflow skip with a notice instead of failing.

| Where | Name | Used by | Value |
|---|---|---|---|
| Actions secret | `KIRO_API_KEY` | `collect-headless.yml`, `pr-review.yml` | Kiro API key. Only the owner pastes it. |
| Actions variable | `AWS_PREVIEW_ROLE_ARN` | `preview-deploy.yml` | Stack output `PreviewDeployRoleArn` of `concursos-radar-github`. |
| Actions variable | `AWS_COLLECT_ROLE_ARN` | `collect-headless.yml` | Stack output `CollectRoleArn` of `concursos-radar-github`. |
| SSM SecureString parameter | `/concursos-radar/prod/github-dispatch-token` | pipeline Lambda (prod) | Fine-grained GitHub token limited to this repository with Actions: read and write. The IaC never creates or stores the value. |
| SSM SecureString parameter (optional) | `/concursos-radar/preview/github-dispatch-token` | pipeline Lambda (preview), only if the preview is deployed with `-c headlessDispatch.preview=true` | Same kind of token. |

The pipeline Lambda has `ssm:GetParameter` on its own parameter name only. Without the parameter or its value, the headless source is recorded as skipped in `meta.json` and the run continues.

Context values passed on the CLI, never committed: `githubOidcProviderArn` (existing GitHub OIDC provider; when absent the shared stack creates one), `alertEmail` (or env `ALERT_EMAIL`), `douUrlTemplate`, `reservedConcurrency`, `headlessDispatch.preview`, `headlessDispatch.prod`.

## 3. First-time setup (owner or architect, once)

1. `npx cdk bootstrap` for the account and us-east-1 (uses your AWS session, `CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` come from the CLI).
2. Check whether the account already has an OIDC provider for `token.actions.githubusercontent.com`. An account can have only one.
3. Deploy the shared stack: `npx cdk deploy concursos-radar-github` and, when a provider exists, add `-c githubOidcProviderArn=<arn>`.
4. Copy the two role ARNs from the outputs into the repository variables `AWS_PREVIEW_ROLE_ARN` and `AWS_COLLECT_ROLE_ARN`.
5. Paste `KIRO_API_KEY` as an Actions secret.
6. If the account has a low Lambda concurrency quota and the deploy fails on reserved concurrency, deploy with `-c reservedConcurrency=-1` (omits the reservation).

## 4. Preview

Every push to `feat/**` and every pull request runs `.github/workflows/preview-deploy.yml`: build, `cdk deploy concursos-radar-preview`, seed sample data, Playwright smoke against the CloudFront URL. The URL is printed in the job summary and in the stack output `SiteUrl`. There is one preview stack, so the page always shows the last deployed branch.

Sample data: the preview serves `editais.json` and `meta.json` with `sample=true` and the banner "DADOS DE AMOSTRA". The workflow runs `scripts/seed-sample.ts`, which writes them only when neither file exists. To do it by hand:

```
SITE_BUCKET=<SiteBucketName output> npm run seed:sample          # skips when data exists
SITE_BUCKET=<SiteBucketName output> npm run seed:sample -- --force
```

Equivalent with the AWS CLI: `npm run sample:data` writes `dist/sample/editais.json` and `dist/sample/meta.json`; copy both with `aws s3 cp <file> s3://<bucket>/<name> --content-type "application/json; charset=utf-8" --cache-control "public, max-age=60"`.

The preview does not dispatch the headless workflow. The 6-hour schedule still runs the Lambda, but a run with no data never publishes: `editais.json` stays byte for byte and `meta.json` keeps `sample=true` and its banner (test: "an empty or total-failure run never overwrites sample editais.json"). CloudFront caches the two data files for 5 minutes.

## 5. Production (manual, not run by CI)

Owner: the repository owner. CI never deploys production.

1. `git checkout main && git pull`, then `npm ci && npm run lint && npm run typecheck && npm test && npm run test:e2e && npm run synth && npm run check:iac-rules`.
2. Create the dispatch token parameter (SecureString) named `/concursos-radar/prod/github-dispatch-token`, once.
3. `npx cdk diff concursos-radar-prod`, read it, then `npx cdk deploy concursos-radar-prod -c alertEmail=<e-mail>`. The alert e-mail creates the SNS subscription and the USD 5 monthly budget; confirm the subscription e-mail from AWS.
4. Seed nothing in production. The first successful headless run publishes the first real data. Until then the page shows an empty state.
5. Confirm the publication: open stack output `SiteUrl`; `curl -sI <SiteUrl>/meta.json` answers 200; the page header shows "Atualizado em dd/mm hh:mm (horário de Brasília)" after the first run; the metric `ConcursosRadar/PublishSuccess` has a datapoint.
6. Rollback: redeploy the previous commit with the same command. Data rollback: copy a previous published set back, `aws s3 cp s3://<bucket>/versions/<timestamp>/editais.json s3://<bucket>/editais.json` and the same for `meta.json`. Versioned copies expire after 30 days.

## 6. Manual collection run

1. Actions tab, workflow "Collect with Kiro headless", Run workflow, fill `bucket` (output `SiteBucketName`) and `function` (output `PipelineFunctionName`) of production. Only the default branch is trusted by the collect role.
2. Without `KIRO_API_KEY`, the variable, or valid inputs, the workflow ends green with the notice "headless skipped" and touches no data.
3. On success the candidates are uploaded to `inbox/editais-<utc time>.json` and the Lambda is invoked with `{"mode":"ingest"}`. When the Kiro run fails, the Lambda is invoked with `{"mode":"ingest","headlessError":"..."}` and the previous data stays.

## 7. DOU collector

The public Diário Oficial site answers `Disallow: /` in robots.txt, so the deterministic DOU collector is off: the Lambda has no `DOU_URL_TEMPLATE`. Kiro headless web search is the primary source. Turn the collector on only with an authorized endpoint (for example an INLABS account the owner holds): deploy with `-c douUrlTemplate=<url containing {day}>`.

## 8. When an alarm fires

All alarms notify the SNS topic of the stack (subscribed only when `alertEmail` was given).

| Alarm | Meaning | First look |
|---|---|---|
| `ScheduleDlqNotEmpty` | The scheduler could not invoke the Lambda after retries | Read the message in the SQS queue named `...ScheduleDlq...`, check the Lambda is not throttled (reserved concurrency 1) |
| `LambdaFailureDlqNotEmpty` | An asynchronous run failed after its retry | Read the queue message and the Lambda log group (14 days retention) |
| `LambdaErrors` | The pipeline threw | Log group of `concursos-radar-<stage>-pipeline` |
| `NoSuccessIn13h` | No publish for 13 hours (two missed 6-hour runs). Missing data counts as breaching | Check the last "Collect with Kiro headless" run, the `KIRO_API_KEY` secret, the dispatch token parameter, and `meta.json` `sources` for the failing source. The page already shows its stale banner after 12 hours |

After fixing the cause, purge the DLQ messages. Published data was never overwritten by a failed run.
