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
| Tabela de assinantes | `concursos-radar-<stage>-subscribers` (chaves `pk` e `sk`, TTL `ttl`) |
| Lambda da API de assinatura | `concursos-radar-<stage>-api` (Function URL atrás do CloudFront em `/api/*`) |
| Lambda do resumo agendado | `concursos-radar-<stage>-digest` |
| Schedule do resumo | `concursos-radar-<stage>-subscriptions-digest`, minuto 30 de cada seis horas |
| Saídas das stacks | `SiteUrl`, `SiteBucketName`, `PipelineFunctionName`, `DispatchTokenParameterName`; stack compartilhada: `PreviewDeployRoleArn`, `CollectRoleArn` |

Preview implantado: `SiteUrl` https://defla2kt876fq.cloudfront.net (URL pública, não é segredo). O provedor OIDC da conta foi reutilizado, não recriado. Os dados de amostra foram semeados com `npm run seed:sample`.

## 2. Secrets, variáveis e parâmetro SSM (nomes exatos)

Antes de rodar qualquer workflow, confira um a um os nomes abaixo contra as configurações do repositório e registre a conferência. Nome divergente por um caractere faz o workflow ser ignorado com um aviso, e não falhar.

| Onde | Nome | Usado por | Valor |
|---|---|---|---|
| Secret do Actions | `KIRO_API_KEY` | `collect-headless.yml`, `pr-review.yml` | Chave de API do Kiro. Só o dono cola. |
| Variável do Actions | `AWS_PREVIEW_ROLE_ARN` | `preview-deploy.yml` | Saída `PreviewDeployRoleArn` de `concursos-radar-github`. |
| Variável do Actions | `AWS_COLLECT_ROLE_ARN` | `collect-headless.yml` | Saída `CollectRoleArn` de `concursos-radar-github`. |
| Variável do Actions | `COLLECT_BUCKET` e `COLLECT_FUNCTION` | `collect-headless.yml` (execução agendada) | Saídas `SiteBucketName` e `PipelineFunctionName` da stack a coletar (hoje a de preview). Não são segredos. |
| Parâmetro SSM SecureString (opcional, desligado por padrão) | `/concursos-radar/prod/github-dispatch-token` | Lambda do pipeline, só se a stack for implantada com `-c headlessDispatch.prod=true` | Token fino do GitHub limitado a este repositório, com Actions: leitura e escrita. A IaC nunca cria nem guarda o valor. Não é necessário na rota agendada pelo GitHub (seção 6). |
| Parâmetro SSM SecureString (opcional, desligado por padrão) | `/concursos-radar/preview/github-dispatch-token` | Lambda do pipeline (preview), só se o preview for implantado com `-c headlessDispatch.preview=true` | Mesmo tipo de token. |

Com `headlessDispatch` ligado, a Lambda só tem `ssm:GetParameter` no nome do próprio parâmetro. Sem o parâmetro ou o valor, a fonte headless fica "ignorado" em `meta.json` e a execução segue; se o último ingest já gravou um status do headless, a Lambda o preserva em vez de sobrescrever com "ignorado".

Rotação do token de dispatch: crie um token novo com o mesmo escopo, grave-o no parâmetro com `--overwrite`, rode a coleta manual (seção 6) para confirmar e revogue o token antigo no GitHub.

Valores de contexto passados na linha de comando, nunca commitados: `githubOidcProviderArn` (provedor OIDC existente; sem ele a stack compartilhada cria um), `alertEmail` (ou a variável de ambiente `ALERT_EMAIL`), `douUrlTemplate`, `reservedConcurrency`, `headlessDispatch.preview`, `headlessDispatch.prod`.

## 3. Primeira configuração (dono ou arquiteto, uma vez)

1. `npx cdk bootstrap` para a conta e a região us-east-1 (usa sua sessão AWS; `CDK_DEFAULT_ACCOUNT` e `CDK_DEFAULT_REGION` vêm da CLI).
2. Confira se a conta já tem provedor OIDC para `token.actions.githubusercontent.com`. Uma conta só pode ter um.
3. Implante a stack compartilhada: `npx cdk deploy concursos-radar-github` e, quando já existir provedor, acrescente `-c githubOidcProviderArn=<arn>`.
3a. Conferir o prefixo OIDC antes de qualquer deploy da stack compartilhada: `gh api repos/pablorhuam/concursos-radar/actions/oidc/customization/sub` (campo `sub_claim_prefix`). Ele deve ser igual a `REPOSITORY_SUB_PREFIX` em `infra/lib/github-stack.ts` (formato imutável `repo:OWNER@OWNER-ID/REPO@REPO-ID`, ver [OIDC reference](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims)). Renomear ou transferir o repositório não muda o prefixo imutável; trocar de repositório (outro id) exige atualizar a constante, o teste `test/infra/oidc-trust.test.ts` e reimplantar a stack. Sintoma de prefixo errado: `Not authorized to perform sts:AssumeRoleWithWebIdentity`.
4. Copie os dois ARNs das saídas para as variáveis `AWS_PREVIEW_ROLE_ARN` e `AWS_COLLECT_ROLE_ARN`.
5. Cole `KIRO_API_KEY` como secret do Actions.
6. Concorrência: a reserva da Lambda fica desligada por padrão, porque contas com a cota padrão de 10 execuções simultâneas rejeitam qualquer reserva ("decreases account's UnreservedConcurrentExecution below its minimum value of [10]"). Só use `-c reservedConcurrency=<número positivo>` depois de pedir aumento de cota. Execuções sobrepostas são evitadas pelo lock no DynamoDB (seção 9).

## 4. Preview

Todo push em `feat/**` e todo pull request roda `.github/workflows/preview-deploy.yml`: build, `cdk deploy concursos-radar-preview`, semeadura de amostra e smoke do Playwright contra a URL do CloudFront. A URL aparece no resumo do job e na saída `SiteUrl`. Há uma stack de preview só, então a página mostra a última branch implantada.

Smoke manual contra o preview:

```
PREVIEW_URL=<SiteUrl> EXPECTED_BUILD=<sha curto> npm run test:preview
```

O smoke confere que `index.html` declara `link rel=icon` para `/favicon.svg` e `apple-touch-icon`, pede os dois arquivos explicitamente (status 200 e content-type), registra MÉTODO URL STATUS e exige zero erros de console e de rede. Também grava capturas de tela em `preview-screenshots/` (ignorada pelo git). `EXPECT_DATA` (`auto` por padrão) define o que o bucket deve servir. Em `auto` o smoke segue o `meta.json`: com `sample=true` exige o banner de amostra e pelo menos 1 edital; com `sample=false` exige ausência do banner, `editais.json` válido pelo schema de `src/core/schema.ts` com pelo menos 1 edital, todo `urlOriginal` na lista de hosts permitidos (`src/core/allowlist.ts`), nenhum título "AMOSTRA:", `meta.sources.headless.status` em ok ou parcial com `reportedAt` de menos de 13 h e `counts.total` igual ao número de editais. `EXPECT_DATA=sample` ou `real` fixa a expectativa e falha se o `meta.json` disser outra coisa.

Dados de amostra: o preview serve `editais.json` e `meta.json` com `sample=true` e o banner "DADOS DE AMOSTRA". O workflow roda `scripts/seed-sample.ts`, que só grava quando nenhum dos dois arquivos existe. À mão:

```
SITE_BUCKET=<saída SiteBucketName> npm run seed:sample          # não faz nada se já houver dados
SITE_BUCKET=<saída SiteBucketName> npm run seed:sample -- --force
```

### Confirmar a versão publicada e invalidar o cache

Cada build grava o id (sha curto) em `<meta name="build">` e no bundle. Para conferir o que a URL serve, sem depender do cache do seu navegador:

```
curl -s <SiteUrl>/ | grep -o '<meta name="build"[^>]*>'
curl -sI <SiteUrl>/ | grep -i cache-control                      # no-cache
curl -sI <SiteUrl>/app.<hash>.js | grep -i cache-control        # public, max-age=31536000, immutable
```

O nome com hash do JS está no HTML (`<script type="module" src=...>`). O deploy já invalida `/*` depois de publicar as páginas. Para invalidar à mão: `aws cloudfront create-invalidation --distribution-id <id> --paths "/*"`. Como as páginas são `no-cache` e os assets têm hash, o navegador pega o build novo na visita seguinte sem limpar cache; se algo parecer velho, compare o id do `<meta name="build">` com o sha esperado antes de culpar o cache. O smoke faz essa comparação (`EXPECTED_BUILD`, preenchido pelo `preview-deploy.yml` com o sha do commit; local, use `git rev-parse --short HEAD`). Detalhes em `DESIGN.md`, seção "Cache e versionamento do site".

O preview não dispara o workflow headless pela Lambda (a agenda do GitHub, seção 6, faz isso). A agenda de 6 horas ainda roda a Lambda, mas uma execução sem dados nunca publica: `editais.json` fica byte a byte e `meta.json` mantém `sample=true` e o banner. O CloudFront guarda os dois arquivos de dados por 5 minutos.

## 5. Produção (manual, não roda na CI)

Responsável: o dono do repositório. A CI nunca implanta produção. Esta seção está documentada e não foi executada.

1. `git checkout main && git pull`, depois `npm ci && npm run lint && npm run typecheck && npm test && npm run test:e2e && npm run synth && npm run check:iac-rules`.
2. Crie o parâmetro SecureString `/concursos-radar/prod/github-dispatch-token`, uma vez.
3. `npx cdk diff concursos-radar-prod`, leia o resultado e então `npx cdk deploy concursos-radar-prod -c alertEmail=<e-mail>`. O e-mail cria a assinatura SNS e o orçamento mensal de US$ 5; confirme a assinatura no e-mail da AWS.
4. Não semeie nada em produção. A primeira execução headless bem-sucedida publica os primeiros dados reais. Até lá a página mostra o estado vazio.
5. Confirme a publicação: abra a saída `SiteUrl`; `curl -sI <SiteUrl>/meta.json` responde 200; o cabeçalho da página mostra "Atualizado em dd/mm hh:mm (horário de Brasília)" depois da primeira execução; a métrica `ConcursosRadar/PublishSuccess` tem um ponto de dados.
6. Rollback de código: reimplante o commit anterior com o mesmo comando. Rollback de dados: copie um conjunto anterior de volta, `aws s3 cp s3://<bucket>/versions/<timestamp>/editais.json s3://<bucket>/editais.json` e o mesmo para `meta.json`. As cópias versionadas expiram em 30 dias.

## 6. Coleta agendada pelo GitHub e execução manual

Decisão "a agenda da coleta headless fica no GitHub" (`DESIGN.md`): o próprio `collect-headless.yml` tem `schedule: cron "17 */6 * * *"` (UTC). O GitHub Actions executa a coleta, grava no inbox pelo OIDC com `AWS_COLLECT_ROLE_ARN` e invoca a Lambda em modo ingest. Nenhum token do GitHub fica na AWS. O EventBridge continua com `rate(6 hours)` para a Lambda ingerir e publicar as fontes determinísticas. Alvo da execução agendada: as variáveis `COLLECT_BUCKET` e `COLLECT_FUNCTION` (a role de coleta aceita as stacks de preview e de produção, só a branch main).

Limitações da rota agendada, e o que fazer:

- O GitHub só dispara `schedule` a partir da branch padrão (`main`) e pode atrasar a execução em horários de pico. O alarme `NoSuccessIn13h` e o aviso de dado velho seguem a publicação das fontes determinísticas e não percebem a coleta headless parada. O sinal dessa falha é a fonte `headless` com status `erro` e a mensagem "sem coleta headless há mais de 13 horas" em `meta.json` (`sources`), visível na página. A Lambda grava esse status quando o último relato do ingest (`reportedAt`) tem mais de 13 horas. Nenhum alarme novo foi criado (alarmes além dos 10 gratuitos cobram).
- Em repositório público, o GitHub desativa workflows agendados depois de 60 dias sem atividade no repositório. Mitigação: a aba Actions mostra o aviso; reative com "Enable workflow" ou faça qualquer commit; a execução manual (abaixo) funciona sempre. Conferir a última execução agendada de "Collect with Kiro headless" faz parte da rotina de saúde.
- Sem `KIRO_API_KEY`, `AWS_COLLECT_ROLE_ARN`, `COLLECT_BUCKET` ou `COLLECT_FUNCTION`, a execução agendada termina verde com o aviso "headless skipped" e não toca nos dados.
- A rota por token (`headlessDispatch`) continua disponível e não deve ser ligada junto com a agenda, para não duplicar o custo do Kiro; a concorrência do workflow serializa os dois caso isso aconteça.

Execução manual:

1. Aba Actions, workflow "Collect with Kiro headless", Run workflow; preencha `bucket` (saída `SiteBucketName`) e `function` (saída `PipelineFunctionName`) ou deixe em branco para usar `COLLECT_BUCKET` e `COLLECT_FUNCTION`. A role de coleta só confia na branch padrão.
2. Sem `KIRO_API_KEY`, sem a variável ou com entradas inválidas, o workflow termina verde com o aviso "headless skipped" e não toca nos dados.
3. Em caso de sucesso, os candidatos vão para `inbox/editais-<hora utc>.json` e a Lambda é invocada com `{"mode":"ingest"}`. Se o Kiro falhar, a Lambda é invocada com `{"mode":"ingest","headlessError":"..."}` e os dados anteriores permanecem.

O passo de invoke falha o workflow quando a Lambda devolve erro de função ou `reason: "locked"` (nesse caso os candidatos ficam no inbox para a próxima ingestão). O Kiro roda antes de qualquer credencial AWS existir no job. O `aws lambda invoke` não aceita `--only-show-errors` (opção só de `aws s3`; o CLI sai com 252, "Unknown options"): a resposta vai para `out/invoke-meta.json`. `test/infra/workflow-aws-cli.test.ts` roda cada comando `aws` dos workflows no parser real do AWS CLI, contra uma porta local fechada e com credenciais fictícias, e falha em exit 252.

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

## 10. Variáveis do repositório da extração e da assinatura (nomes exatos)

Variáveis do Actions (não são segredos). Conferir um a um contra as configurações do repositório antes de rodar a coleta e registrar a conferência.

| Variável | Usada por | Valor |
|---|---|---|
| `COLLECT_BUCKET`, `COLLECT_FUNCTION` | `collect-headless.yml` | Alvo da execução agendada (seção 6): saídas `SiteBucketName` e `PipelineFunctionName` da stack. Validados por regex antes de qualquer uso |
| `SITE_URL` | `collect-headless.yml` | URL pública do site (saída `SiteUrl`), para o workflow ler o `editais.json` publicado e extrair só o que falta. Sem ela, só os candidatos novos são processados |
| `KIRO_EXTRACT_MODEL` | `collect-headless.yml`, `scripts/headless-extract.sh` | Id do modelo da extração. Padrão do script: `claude-opus-5.5` |
| `KIRO_EXTRACT_FALLBACK_MODEL` | os mesmos | Modelo de reserva. Padrão: `claude-sonnet-5.5` |
| `PRIVACY_CONTACT_EMAIL` | Nenhum código a lê hoje | Canal de contato do titular (decisão D19, `docs/LGPD.md`). O dono informa o valor; antes de ligar o envio real, esse e-mail precisa estar publicado em `web/privacidade.html` |

Ids dos modelos: a primeira execução real (run #2 da coleta headless) provou a `KIRO_API_KEY` e o id `claude-opus-5.5`: a coleta registrou `Credits: 0.99` (32 s) e a extração, `Credits: 1.20` por documento (15 s). `claude-sonnet-5.5`, a reserva, segue sem uso real. Se o modelo for recusado, o script cai no modelo de reserva e, se os dois falharem, os editais ficam "Não extraído" e a publicação segue. Para trocar, defina `KIRO_EXTRACT_MODEL`; leia a linha `Credits` (seção 14).

## 11. Ligar o envio real (só depois da aprovação do dono)

O envio real está desligado em todos os ambientes (`SENDING_ENABLED=false`, padrão fixo no CDK). O agente nunca liga, nunca envia nada real e nunca usa o endereço ou o número do dono para teste sem uma aprovação escrita do dono. Sem aprovação, este passo não é executado.

Nomes que precisam existir (só nomes; valores são do dono):

| Onde | Nome | Quem cria | Observação |
|---|---|---|---|
| Parâmetro SSM | `/concursos-radar/<stage>/subscriptions-pepper` | dono | 32 ou mais caracteres aleatórios; obrigatório fora do modo de teste |
| Parâmetro SSM | `/concursos-radar/<stage>/whatsapp-token` | dono | Token da API do WhatsApp; só lido com o envio ligado |
| Parâmetro SSM | `/concursos-radar/<stage>/site-url` | a stack | URL pública; a IaC o cria |
| Propriedade da stack | `sendingEnabled` | dono, por commit revisado | Só o valor `true` liga; exige as quatro propriedades abaixo juntas, senão o `cdk synth` falha |
| Propriedade da stack | `emailFrom` | dono | Endereço remetente de uma identidade verificada no SES; a IAM só permite `ses:SendEmail` nessa identidade |
| Propriedade da stack | `whatsappPhoneNumberId` | dono | Id do número da API do WhatsApp |
| Propriedade da stack | `whatsappTemplateConfirm` | dono | Nome do modelo aprovado de confirmação |
| Propriedade da stack | `whatsappTemplateDigest` | dono | Nome do modelo aprovado do resumo |
| Ambiente da Lambda (derivado) | `SENDING_ENABLED`, `EMAIL_FROM`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_CONFIRM`, `WHATSAPP_TEMPLATE_DIGEST`, `WHATSAPP_TOKEN_PARAM`, `PEPPER_PARAM`, `SITE_URL_PARAM` | a stack | Não se edita na mão; opcionais `SES_CONFIGURATION_SET`, `WHATSAPP_LANGUAGE` (`pt_BR`) e `WHATSAPP_GRAPH_VERSION` |
| Variável do repositório | `PRIVACY_CONTACT_EMAIL` | dono | Ver seção 10 |

`infra/bin/app.ts` não lê essas propriedades de contexto de propósito: ligar o envio exige um commit que as passe à `SiteStack`, o que obriga uma revisão do PR e deixa o registro no histórico. Não há comando de linha que ligue o envio por acidente.

Ordem, sem pular passos:

1. Aprovação escrita do dono para ligar o envio, dizendo o canal (e-mail, WhatsApp ou os dois) e o orçamento mensal de mensagens. Leia `docs/COST.md`: o WhatsApp custa fora da conta AWS e não aparece no AWS Budgets.
2. Controlador e contato: o dono define `PRIVACY_CONTACT_EMAIL`, o e-mail é publicado em `web/privacidade.html` e o PR que fizer isso atualiza `docs/LGPD.md` no mesmo commit.
3. E-mail: verifique a identidade (domínio ou endereço) no SES, tire a conta do sandbox do SES e crie, se quiser, um conjunto de configuração.
4. WhatsApp: conta da plataforma, número, verificação do negócio e modelos de confirmação e de resumo aprovados pela Meta (a categoria é decidida pela Meta). Corpo dos modelos conforme `OutboundMessage.whatsappParams` em `src/messaging/`.
5. Crie os parâmetros SSM acima (`subscriptions-pepper` e `whatsapp-token`) como SecureString.
6. Checklist de nomes: liste os nomes que o código e a CI esperam (esta seção e a seção 2), compare um a um com o que está cadastrado e registre a conferência no PR. Nome divergente se corrige antes de rodar.
7. Abra um PR que passe as propriedades à `SiteStack`; rode `npm run synth` e `npm test` (o teste de infraestrutura confere o conjunto de permissões) e leia o `cdk diff`.
8. Só depois de o dono dizer "pode ligar", implante. O primeiro envio é para o endereço do próprio dono, com a frase dele autorizando esse endereço.
9. Confirme: o cadastro deixa de responder 503, a confirmação chega, o cancelamento funciona em um toque e `/api/sandbox/outbox` responde 404 (produção nunca é modo de teste).
10. Reversão: apague as propriedades (ou `sendingEnabled`) e reimplante; o cadastro volta a responder 503 e nada mais é enviado. Mensagens já enviadas não se desfazem.

## 12. Modo de teste do preview

O preview roda com `SUBSCRIPTION_MODE=sandbox` e envio desligado: o link de confirmação aparece na tela, a mensagem vai para uma caixa de saída falsa e um aviso diz que nenhuma mensagem é enviada. O CDK recusa esse modo em produção.

- Ler a caixa de saída: na própria tela de gerenciamento do preview, ou a rota `GET /api/sandbox/outbox` do site, com o parâmetro `manageToken` na consulta (as 50 mensagens mais novas, contato mascarado, sete dias). Em produção a rota responde 404.
- Smoke do preview: `PREVIEW_URL=<SiteUrl> npm run test:preview`. Ele se recusa a rodar se `/api/status` não disser `sandbox:true`, usa contatos fictícios (`example.invalid` e `+15555550123`) e nunca toca em endereço real. Ele faz quatro inscrições por execução (e-mail e WhatsApp, em dois projetos de navegador) e o limite do site é de cinco inscrições por IP por hora: rodar o smoke duas vezes na mesma hora, ou junto de outro teste manual, devolve 429 ("Muitas tentativas"). Espere a virada da hora; o limite não é afrouxado para teste.

## 13. Remover um assinante e reprocessar extrações

Remover um assinante (pedido do titular):

1. Peça que o titular cancele pelo link de qualquer mensagem (apaga o contato na hora). Sem o link, o dono localiza o perfil na tabela `concursos-radar-<stage>-subscribers` pelo `pk` `SUB#<id>`.
2. Para apagar o perfil inteiro: `aws dynamodb delete-item` em `pk=SUB#<id>`, `sk=PROFILE`, e nos itens `OUT#...` do mesmo `pk`. Use sua sessão AWS; nada de valores neste repositório.
3. O item de supressão `SUPP#<hmac>` (só hash) evita que a pessoa receba de novo. Só o apague a pedido explícito do titular, sabendo que isso permite um novo cadastro.
4. Registre o pedido e o prazo (15 dias, `docs/LGPD.md`).

Reprocessar extrações que falharam:

1. Um edital `nao_extraido` volta sozinho à fila a cada execução, até 3 tentativas (`extracaoTentativas`).
2. Reabrir um edital que gastou as 3 tentativas exige zerar `extracaoTentativas` do item no `editais.json` publicado. Não existe comando pronto para isso: é um passo manual do dono, seguido da coleta manual (seção 6). Depois de trocar o modelo ou o prompt, faça isto uma vez e observe a linha `Credits`.
3. Falha em todos os documentos (código 10 do `scripts/headless-extract.sh`, aviso no workflow) não gasta tentativa e não impede a publicação.

## 14. Ler a linha Credits e reverter o preview

- Créditos: o `scripts/headless-extract.sh` copia a linha `Credits: N` que o Kiro 3.14.0 ou mais novo imprime no stderr para `out/extract-credits.log`, com a chave do edital e o modelo, e o workflow a mostra no log do passo de extração (`Credits lines: N`). Some os valores e divida pelo número de chamadas: esse é o P1 de `docs/COST.md`. Registre a diferença ali.
- Reverter o preview: o preview é uma stack só. Para voltar à versão anterior, dê um novo push com o commit anterior na branch `feat/**` (o workflow reimplanta) ou rode `npx cdk deploy concursos-radar-preview` no commit anterior. Para remover o preview inteiro: `npx cdk destroy concursos-radar-preview`; a tabela de assinantes do preview é destruída junto (política DESTROY), a de produção é RETAIN.

## 15. Busca na web para campos faltantes

- Ler os créditos: o `scripts/headless-search-fields.sh` copia a linha `Credits: N` do Kiro para `out/search-credits.log` (chave do edital e modelo), e o workflow mostra `Credits lines: N` no passo "Run headless search for missing fields". Some os valores e divida pelo número de chamadas para obter o custo por busca de `docs/COST.md`.
- Inspecionar o que foi buscado: no bucket de entrada, `inbox/searches/<chave>.json` (saída do modelo) e `inbox/search-text/<chave>.txt` (texto da fonte baixada por script). A ingestão limpa esses arquivos depois de aplicar. No `editais.json` publicado, procure `origem` "busca", `fonteUrl` e `buscaTentativas` no edital.
- Desligar a busca: remova ou comente os três passos de busca em `.github/workflows/collect-headless.yml` ("Select search targets", "Run headless search for missing fields" e "Download search sources as text") e o passo "Upload searches to the inbox". A publicação continua sem eles. A variável `KIRO_SEARCH_MAX` não existe nesta versão: o limite de 5 por execução está em `scripts/select-search-targets.mjs` (`MAX_SEARCH_PER_RUN`). Para trocar o modelo, defina a variável `KIRO_SEARCH_MODEL` (se vazia, vale `KIRO_EXTRACT_MODEL`).
- Reabrir um edital que gastou as 3 tentativas de busca exige zerar `buscaTentativas` no `editais.json` publicado, como na extração (seção 13).
- A busca real só roda na `main`: a role de coleta só confia nela e precisa de `KIRO_API_KEY`.
