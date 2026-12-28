# Runbook

Passos operacionais do concursos-radar. A região é sempre us-east-1. Nenhum id de conta, ARN ou valor de segredo fica neste repositório: os comandos leem esses dados da sua sessão AWS ou das saídas das stacks.

## 1. Nomes

| Tipo | Nome |
|---|---|
| Stack de preview | `concursos-radar-preview` |
| Stack de produção | `concursos-radar-prod` |
| Stack compartilhada (provedor OIDC e as duas roles do GitHub) | `concursos-radar-github` |
| Lambda do pipeline | `concursos-radar-<stage>-pipeline` (preview: `concursos-radar-preview-pipeline`) |
| Tabela DynamoDB | `concursos-radar-<stage>-items` (inclui o item de lock `lock#pipeline`) |
| Schedule do EventBridge Scheduler | `concursos-radar-<stage>-every-6h`, `rate(6 hours)` |
| Role de deploy do preview | `concursos-radar-github-preview-deploy` |
| Role de coleta | `concursos-radar-github-collect` |
| Budget (produção, só com e-mail de alerta) | `concursos-radar-monthly-usd-5` |
| Métrica customizada | namespace `ConcursosRadar`, nome `PublishSuccess` |
| Saídas das stacks | `SiteUrl`, `SiteBucketName`, `PipelineFunctionName`, `DispatchTokenParameterName`; stack compartilhada: `PreviewDeployRoleArn`, `CollectRoleArn` |

Preview implantado: `SiteUrl` https://defla2kt876fq.cloudfront.net (URL pública, não é segredo). O provedor OIDC da conta foi reutilizado, não recriado. Os dados de amostra foram semeados com `npm run seed:sample`.

## 2. Secrets, variáveis e parâmetro SSM (nomes exatos)

Antes de rodar qualquer workflow, confira um a um os nomes abaixo contra as configurações do repositório e registre a conferência. Nome divergente por um caractere faz o workflow ser ignorado com um aviso, e não falhar.

| Onde | Nome | Usado por | Valor |
|---|---|---|---|
| Secret do Actions | `KIRO_API_KEY` | `collect-headless.yml`, `pr-review.yml` | Chave de API do Kiro. Só o dono cola. |
| Variável do Actions | `AWS_PREVIEW_ROLE_ARN` | `preview-deploy.yml` | Saída `PreviewDeployRoleArn` de `concursos-radar-github`. |
| Variável do Actions | `AWS_COLLECT_ROLE_ARN` | `collect-headless.yml` | Saída `CollectRoleArn` de `concursos-radar-github`. |
| Parâmetro SSM SecureString | `/concursos-radar/prod/github-dispatch-token` | Lambda do pipeline (produção) | Token fino do GitHub limitado a este repositório, com Actions: leitura e escrita. A IaC nunca cria nem guarda o valor. |
| Parâmetro SSM SecureString (opcional) | `/concursos-radar/preview/github-dispatch-token` | Lambda do pipeline (preview), só se o preview for implantado com `-c headlessDispatch.preview=true` | Mesmo tipo de token. |

A Lambda só tem `ssm:GetParameter` no nome do próprio parâmetro. Sem o parâmetro ou o valor, a fonte headless fica "ignorado" em `meta.json` e a execução segue.

Rotação do token de dispatch: crie um token novo com o mesmo escopo, grave-o no parâmetro com `--overwrite`, rode a coleta manual (seção 6) para confirmar e revogue o token antigo no GitHub.

Valores de contexto passados na linha de comando, nunca commitados: `githubOidcProviderArn` (provedor OIDC existente; sem ele a stack compartilhada cria um), `alertEmail` (ou a variável de ambiente `ALERT_EMAIL`), `douUrlTemplate`, `reservedConcurrency`, `headlessDispatch.preview`, `headlessDispatch.prod`.

## 3. Primeira configuração (dono ou arquiteto, uma vez)

1. `npx cdk bootstrap` para a conta e a região us-east-1 (usa sua sessão AWS; `CDK_DEFAULT_ACCOUNT` e `CDK_DEFAULT_REGION` vêm da CLI).
2. Confira se a conta já tem provedor OIDC para `token.actions.githubusercontent.com`. Uma conta só pode ter um.
3. Implante a stack compartilhada: `npx cdk deploy concursos-radar-github` e, quando já existir provedor, acrescente `-c githubOidcProviderArn=<arn>`.
4. Copie os dois ARNs das saídas para as variáveis `AWS_PREVIEW_ROLE_ARN` e `AWS_COLLECT_ROLE_ARN`.
5. Cole `KIRO_API_KEY` como secret do Actions.
6. Concorrência: a reserva da Lambda fica desligada por padrão, porque contas com a cota padrão de 10 execuções simultâneas rejeitam qualquer reserva ("decreases account's UnreservedConcurrentExecution below its minimum value of [10]"). Só use `-c reservedConcurrency=<número positivo>` depois de pedir aumento de cota. Execuções sobrepostas são evitadas pelo lock no DynamoDB (seção 9).

## 4. Preview

Todo push em `feat/**` e todo pull request roda `.github/workflows/preview-deploy.yml`: build, `cdk deploy concursos-radar-preview`, semeadura de amostra e smoke do Playwright contra a URL do CloudFront. A URL aparece no resumo do job e na saída `SiteUrl`. Há uma stack de preview só, então a página mostra a última branch implantada.

Smoke manual contra o preview:

```
PREVIEW_URL=<SiteUrl> EXPECT_SAMPLE=true npm run test:preview
```

O smoke confere que `index.html` declara `link rel=icon` para `/favicon.svg` e `apple-touch-icon`, pede os dois arquivos explicitamente (status 200 e content-type), registra MÉTODO URL STATUS e exige zero erros de console e de rede. Também grava capturas de tela em `preview-screenshots/` (ignorada pelo git). Com `EXPECT_SAMPLE=true`, confere os dados de amostra; sem ele, as checagens que dependem de dados reais não rodam.

Dados de amostra: o preview serve `editais.json` e `meta.json` com `sample=true` e o banner "DADOS DE AMOSTRA". O workflow roda `scripts/seed-sample.ts`, que só grava quando nenhum dos dois arquivos existe. À mão:

```
SITE_BUCKET=<saída SiteBucketName> npm run seed:sample          # não faz nada se já houver dados
SITE_BUCKET=<saída SiteBucketName> npm run seed:sample -- --force
```

O preview não dispara o workflow headless. A agenda de 6 horas ainda roda a Lambda, mas uma execução sem dados nunca publica: `editais.json` fica byte a byte e `meta.json` mantém `sample=true` e o banner. O CloudFront guarda os dois arquivos de dados por 5 minutos.

## 5. Produção (manual, não roda na CI)

Responsável: o dono do repositório. A CI nunca implanta produção. Esta seção está documentada e não foi executada.

1. `git checkout main && git pull`, depois `npm ci && npm run lint && npm run typecheck && npm test && npm run test:e2e && npm run synth && npm run check:iac-rules`.
2. Crie o parâmetro SecureString `/concursos-radar/prod/github-dispatch-token`, uma vez.
3. `npx cdk diff concursos-radar-prod`, leia o resultado e então `npx cdk deploy concursos-radar-prod -c alertEmail=<e-mail>`. O e-mail cria a assinatura SNS e o orçamento mensal de US$ 5; confirme a assinatura no e-mail da AWS.
4. Não semeie nada em produção. A primeira execução headless bem-sucedida publica os primeiros dados reais. Até lá a página mostra o estado vazio.
5. Confirme a publicação: abra a saída `SiteUrl`; `curl -sI <SiteUrl>/meta.json` responde 200; o cabeçalho da página mostra "Atualizado em dd/mm hh:mm (horário de Brasília)" depois da primeira execução; a métrica `ConcursosRadar/PublishSuccess` tem um ponto de dados.
6. Rollback de código: reimplante o commit anterior com o mesmo comando. Rollback de dados: copie um conjunto anterior de volta, `aws s3 cp s3://<bucket>/versions/<timestamp>/editais.json s3://<bucket>/editais.json` e o mesmo para `meta.json`. As cópias versionadas expiram em 30 dias.

## 6. Execução manual da coleta

1. Aba Actions, workflow "Collect with Kiro headless", Run workflow, preencha `bucket` (saída `SiteBucketName`) e `function` (saída `PipelineFunctionName`) de produção. A role de coleta só confia na branch padrão.
2. Sem `KIRO_API_KEY`, sem a variável ou com entradas inválidas, o workflow termina verde com o aviso "headless skipped" e não toca nos dados.
3. Em caso de sucesso, os candidatos vão para `inbox/editais-<hora utc>.json` e a Lambda é invocada com `{"mode":"ingest"}`. Se o Kiro falhar, a Lambda é invocada com `{"mode":"ingest","headlessError":"..."}` e os dados anteriores permanecem.

O passo de invoke falha o workflow quando a Lambda devolve erro de função ou `reason: "locked"` (nesse caso os candidatos ficam no inbox para a próxima ingestão). O Kiro roda antes de qualquer credencial AWS existir no job.

Para atualizar o Kiro CLI, mude `KIRO_CLI_VERSION` e `KIRO_INSTALLER_SHA256` nos workflows `collect-headless.yml` e `pr-review.yml` no mesmo commit (o checksum é `curl -fsSL https://cli.kiro.dev/install | sha256sum`, depois de ler o script). Um checksum que não confere faz o workflow falhar antes de executar o instalador.

A execução real do Kiro headless não foi comprovada. A primeira execução manual é o teste real: confira o log do workflow, o objeto em `inbox/` e `meta.json` `sources.headless`.

## 7. Coletor do DOU

O site público do Diário Oficial responde `Disallow: /` no robots.txt do in.gov.br, e o INLABS exige conta autorizada. Por isso o coletor determinístico do DOU fica desligado (a Lambda não tem `DOU_URL_TEMPLATE`) e a busca web do Kiro headless é a fonte principal. Se a busca falha ou a chave não existe, o último JSON publicado permanece e a fonte fica marcada como erro ou ignorada em `meta.json`. Para ligar o coletor, use um endpoint autorizado (por exemplo, uma conta INLABS do dono): `-c douUrlTemplate=<url com {day}>`.

## 8. Quando um alarme dispara

Todos os alarmes notificam o tópico SNS da stack (com assinatura só quando `alertEmail` foi informado).

| Alarme | Significado | Primeira checagem |
|---|---|---|
| `ScheduleDlqNotEmpty` | O scheduler não conseguiu invocar a Lambda depois dos retries | Leia a mensagem na fila SQS `...ScheduleDlq...` e confira se a Lambda não está com throttling (cota de concorrência da conta) |
| `LambdaFailureDlqNotEmpty` | Uma execução assíncrona falhou depois do retry | Leia a mensagem da fila e o log group da Lambda (retenção de 14 dias) |
| `LambdaErrors` | O pipeline lançou erro | Log group de `concursos-radar-<stage>-pipeline` |
| `NoSuccessIn13h` | Sem publicação por 13 horas (duas execuções de 6 horas perdidas). Dado ausente conta como violação | Confira a última execução de "Collect with Kiro headless", o secret `KIRO_API_KEY`, o parâmetro do token e `meta.json` `sources` da fonte com problema. A página já mostra o aviso de dado velho depois de 12 horas |

Depois de corrigir a causa, esvazie as mensagens da DLQ. Uma execução com falha nunca sobrescreveu dados publicados.

## 9. Lock de execução

Cada execução grava o item `lock#pipeline` na tabela `concursos-radar-<stage>-items` com `owner`, `expiresAt` (agora mais 360 segundos) e `ttl`, e o apaga ao terminar (em `finally`). Se outra execução está com o lock válido, a nova registra "lock held by another run, exiting without changes" no log e termina sem alterar dados. Num ingest bloqueado, os arquivos de `inbox/` ficam e a próxima execução os lê (o inbox expira em 7 dias). Se uma execução cair no meio, o lock vence sozinho em até 6 minutos. Para liberar na hora, apague o item `lock#pipeline` da tabela.
