# DESIGN.md

> Decisões aprovadas pelo dono em 2026-12-27.
>
> Seções de assinatura, API, resumo agendado e extração: decididas em 2026-12-28 pelo agente a partir do pedido do dono (ver `PRODUCT.md`, D10 a D19); o dono confirma na revisão do PR.

## Princípios de arquitetura

Serverless e barata: S3 privado atrás do CloudFront (OAC), três Lambdas (pipeline, API de assinatura e resumo agendado), duas tabelas DynamoDB sob demanda (editais e assinantes), dois schedules do EventBridge Scheduler. Sem WAF, NAT, VPC, RDS, API Gateway ou balanceador (regra estática em `scripts/check-iac-rules.mjs`, com prova vermelho/verde). Núcleo puro em `src/core`, handlers finos em `src/pipeline`, site estático em `web/`.

```mermaid
flowchart LR
  EB[EventBridge Scheduler<br/>rate 6 hours] -->|mode collect| L[Lambda pipeline]
  L -->|lock condicional| D[(DynamoDB items + lock)]
  CR[cron 6 h do GitHub<br/>branch main] --> GH[GitHub Actions<br/>collect-headless]
  L -.->|workflow_dispatch opcional<br/>token no SSM, desligado| GH
  GH -->|kiro-cli headless<br/>web_search| K[Kiro]
  GH -->|download do edital<br/>script, sem modelo| ED[Sites oficiais<br/>allowlist e robots.txt]
  GH -->|kiro-cli sem ferramentas<br/>extracao por edital| K
  GH -->|inbox/editais, extractions,<br/>edital-text| S[(S3 privado)]
  GH -->|invoke mode ingest| L
  L -->|versions/ copia para live| S
  S -->|OAC| CF[CloudFront]
  CF --> U[Pagina estatica]
  U -->|/api/* mesma origem| CF
  CF -->|Function URL<br/>x-origin-verify| API[Lambda API<br/>assinaturas]
  API --> SUB[(DynamoDB assinantes<br/>TTL, sem PITR)]
  EB2[EventBridge Scheduler<br/>minuto 30 de 6 em 6 horas] --> DG[Lambda resumo]
  DG -->|le editais.json| S
  DG --> SUB
  API & DG -->|porta Sender| SND{{SENDING_ENABLED}}
  SND -->|false: padrao| FAKE[Caixa de saida falsa]
  SND -.true, so apos aprovacao.-> SES[Amazon SES e WhatsApp Business]
  EB -.falha.-> Q1[SQS DLQ]
  L -.falha async.-> Q2[SQS DLQ]
  Q1 & Q2 & L & API & DG --> A[Alarmes CloudWatch + SNS]
```

## Por que Lambda e não Step Functions

O fluxo é curto e linear (coletar, deduplicar, publicar), roda em segundos e tem retry simples em código (`src/pipeline/retry.ts`). Step Functions acrescentaria custo por transição, um segundo artefato de IaC e mais pontos de falha sem ganho de visibilidade que os logs e as métricas já não deem.

## Onde roda o headless

O Kiro headless roda em um workflow do GitHub Actions (`.github/workflows/collect-headless.yml`) agendado pelo próprio GitHub (`schedule`, a cada 6 horas), sem token do GitHub na AWS. O disparo pela Lambda via `workflow_dispatch` continua disponível e desligado por padrão (decisão "a agenda da coleta headless fica no GitHub" abaixo).

| Opção | Custo | Problema |
|---|---|---|
| GitHub Actions (escolhida) | Minutos grátis em repositório público; a chave Kiro é cobrada no plano Kiro | Dependência do GitHub; mitigada pelo fallback que mantém o último JSON |
| CodeBuild | Cerca de US$ 3 por mês para 120 execuções | Custo fixo maior que todo o resto da conta e mais IaC |
| Lambda em contêiner | Pouco | Empacotar o `kiro-cli` e respeitar o limite de 15 minutos; imagem para manter |

Limites: Lambda 256 MB, timeout de 5 minutos; retry de 3 tentativas com espera exponencial por fonte; scheduler com 2 tentativas e idade máxima de 1 hora; no máximo 200 itens e 1 MB por saída do headless; no máximo 20 arquivos de inbox por execução.

### Decisão: a agenda da coleta headless fica no GitHub, não num token na AWS

Pedido do dono, preservado: "deixando só o secret KIRO_API_KEY para ele colar na tela do GitHub".

- Problema: o disparo pela Lambda exige um token pessoal do GitHub no SSM, segredo que só o dono cria. Isso seria um segundo toque do dono.
- Escolha: `schedule: cron "17 */6 * * *"` em `collect-headless.yml`. O GitHub agenda, grava no inbox por OIDC (`AWS_COLLECT_ROLE_ARN`) e invoca a Lambda em modo ingest. O EventBridge `rate(6 hours)` segue ingerindo e publicando. Sem token, a Lambda marca o disparo como "ignorado" só quando ainda não há status do headless; o status gravado pelo último ingest é preservado por até 13 horas (campo opcional `reportedAt` em `sources.headless`; meta antigo sem o campo continua válido e o relógio começa na primeira coleta). Depois disso a fonte vira `erro` ("sem coleta headless há mais de 13 horas").
- Alternativa descartada: manter o token de dispatch como único caminho. Custo: um segredo de longa duração a mais, rotação manual e um toque a mais do dono.
- Custo e segurança: nenhum recurso novo na AWS. A role de coleta continua só na branch `main` (`schedule` usa o `sub` da branch padrão), só `s3:PutObject` em `inbox/*` e `lambda:InvokeFunction` na função do pipeline, agora dos dois estágios (preview e produção), porque a produção ainda não existe e a coleta real roda no preview. O alvo vem das variáveis `COLLECT_BUCKET` e `COLLECT_FUNCTION`, validadas por regex.
- Trust OIDC (decisão): as roles confiam no `sub` imutável que este repositório emite (`repo:pablorhuam@322740/concursos-radar@1514256415:...`, constante `REPOSITORY_SUB_PREFIX` em `infra/lib/github-stack.ts`). Coleta: `StringEquals` exato em `main`. Preview: `feat/*` e `pull_request`. Alternativa descartada: aceitar também o formato legado `repo:OWNER/REPO`, porque o repositório nunca o emite e aceitá-lo só ampliaria a confiança. Também não se adicionou `job_workflow_ref`: a doc do GitHub o descreve para workflows reutilizáveis e o suporte como condition key da AWS não foi confirmado. Teste: `test/infra/oidc-trust.test.ts`.
- Consequências: `headlessDispatch` passa a ser desligado por padrão em todos os estágios. Limitações: o GitHub só agenda a partir da branch padrão, pode atrasar, e desativa workflows agendados de repositório público após 60 dias sem atividade (mitigações em `docs/RUNBOOK.md`, seção 6).

## Extração de campos do edital (R3 e R4)

Fluxo no mesmo workflow, sempre antes de qualquer credencial AWS: (1) `scripts/fetch-edital-text.mjs` baixa o edital oficial sem modelo e sem segredos (https, host na allowlist em cada redirecionamento, `robots.txt` do host para o agente `ConcursosRadarBot`, 30 s, 15 MB, só PDF ou HTML, `pdftotext -layout` para PDF, 120 mil caracteres, no máximo 20 editais por execução); (2) `scripts/headless-extract.sh` chama o Kiro uma vez por edital, com `--model "$KIRO_EXTRACT_MODEL"` e `--trust-tools=` vazio (nenhuma ferramenta: o texto entra só por stdin, delimitado como dado não confiável); (3) o ingest (`src/pipeline/handler.ts`, `src/core/extraction.ts`) valida cada campo e publica `extracao` no `editais.json`.

Por que o download é um script: o `web_fetch` do Kiro só lê `text/html` (PDF falha) e um documento hostil não pode comandar ferramentas. Os arquivos de extração e o texto lido sobem para `inbox/extractions/<chave>.json` e `inbox/edital-text/<chave>.txt`; a chave é `sha256(urlOriginal)` (32 hex), então o script não precisa conhecer o `id` (que só existe após o dedupe).

Regras de validação por campo (`validateExtraction`): esquema zod; datas reais dentro de `[publicadoEm - 1 ano, publicadoEm + 3 anos]`; inscrição de abertura antes do fim, prova depois da abertura, fim da isenção até o fim das inscrições; taxa de 0 a 1000 e remuneração de 500 a 100000, com mínimo menor ou igual ao máximo; UF entre as 27; texto sem marcação, URL ou caracteres de controle e com limite de tamanho; o `trecho` citado precisa aparecer literalmente no texto baixado (espaços normalizados), senão a confiança vira no máximo 0,5. Limiar `CONFIDENCE_PUBLISH = 0.85`: confiança maior ou igual a 0,85, validação ok e trecho verificado resultam em `confirmado`; qualquer outro caso publica o valor marcado `nao_confirmado` (ou descarta se o esquema é inválido ou o valor é implausível). Prosa do modelo nunca é gravada.

Precedência: `id`, `urlOriginal`, `status` e os campos legados nunca mudam por causa do modelo. Um valor não confirmado que contradiz o que uma fonte determinística já informou é descartado. Um campo já `confirmado` não é rebaixado por uma nova execução pior. Quem lê usa `extracao` primeiro e o campo legado depois.

Fallback e reprocessamento: falha de leitura do documento (`robots`, `sem_texto`, `tipo`, `tamanho`, rede) ou saída inválida do modelo gasta uma de 3 tentativas do edital (`extracaoTentativas`) e o marca `nao_extraido`; ele volta à fila na próxima execução até esgotar as tentativas. Falha do `kiro-cli` (queda, tempo esgotado, modelo recusado) não gasta tentativa. Nenhuma falha de extração impede a publicação dos editais coletados. A lista de editais publicados vem de `vars.SITE_URL` (variável do repositório, URL pública do site); sem ela só os candidatos novos são processados.

### Decisão: modelo da extração

Escolha: `claude-opus-5.5` (Claude Opus 5.5, 2,0x), com `claude-sonnet-5.5` (1,3x) em `KIRO_EXTRACT_FALLBACK_MODEL` quando o primário é recusado ou está indisponível. Alternativa descartada: Opus 5 e 4.x (2,2x, mais caros e mais antigos), Fable 5.x (6x, só Enterprise) e GPT-5.6 Sol (4,4x). Sonnet como padrão economizaria 35%, mas a tarefa pede a maior precisão com custo contido (o requisito é "modelo de maior precisão, não precisa ser o último"). Opus 5.5 é o Opus mais barato da tabela. `--effort` não é usado: os níveis aceitos dependem do modelo e a documentação não lista os do 5.5.

Fontes: tabela de modelos e multiplicadores em https://kiro.dev/docs/cli/chat/model-selection/ ; flag `--model <id>` em https://kiro.dev/docs/cli/headless/ ; formato do id (minúsculas, hífen, versão com ponto) em https://kiro.dev/docs/models/ , exemplo `kiro-cli settings chat.defaultModel claude-opus-4.8`. **Não verificado:** a documentação traz literalmente apenas `claude-opus-4.8`; `claude-opus-5.5` e `claude-sonnet-5.5` seguem o mesmo padrão, mas nenhuma página consultada os lista como id de CLI. Por isso o id é a variável `KIRO_EXTRACT_MODEL` (padrão no script e no workflow: `claude-opus-5.5`). Se ambos forem recusados, a extração falha inteira (código 10, aviso no workflow) e a publicação segue. Para trocar, defina a variável do repositório; `claude-opus-4.8` é o único id comprovado na documentação.

## Assinaturas por e-mail e WhatsApp

Código: contrato e regras puras em `src/core/subscription.ts` e `src/core/subscription-api.ts` (zod, compartilhados com a página), serviço em `src/subscriptions/`, mensagens e remetentes em `src/messaging/`, handlers `src/subscriptions/api.ts` (API) e o resumo agendado. A página fala com a API pelas rotas `#/assinar` e `#/assinatura/{confirmar|gerenciar|cancelar}/{token}`.

### Decisão: CloudFront na frente da API, Function URL sem OAC

Escolha: Lambda Function URL com autenticação NONE, atrás de um comportamento `api/*` do CloudFront (todos os métodos, sem cache, só HTTPS, sem cookies, `Host` não repassado, repassando `CloudFront-Viewer-Address`, `Origin`, `Content-Type` e query strings). O CloudFront acrescenta o cabeçalho `x-origin-verify`; a Lambda compara em tempo constante e responde 403 sem trabalhar quando ele falta. O valor é a parte GUID do `AWS::StackId`. Mesma origem: a CSP continua `connect-src 'self'` e não há CORS.

Alternativa descartada: OAC com `AWS_IAM`. Com OAC todo POST precisa carregar `x-amz-content-sha256` do corpo; provedores de e-mail que fazem cancelamento com um clique (RFC 8058, regras de remetente em massa do Gmail e do Yahoo) fazem POST direto na URL do cabeçalho `List-Unsubscribe`, sem esse cabeçalho, e o cancelamento quebraria. Também exigiria `crypto.subtle` na página. Segunda alternativa descartada: Function URL direta com CORS restrito, porque obrigaria a ampliar a CSP.

Risco residual (também em `SECURITY.md`): a Function URL é pública; quem souber o GUID (visível a quem descreve a stack, a origem do CloudFront ou o ambiente da Lambda) contorna o CloudFront, mas a Lambda aplica a mesma validação, o limite de corpo, a checagem de `Origin` e os limites de taxa. Não foi testado em deploy real (nenhum deploy foi permitido); se o CloudFront recusar `Content-Type` na política de origem, o plano é usar `AllViewerExceptHostHeader` e perder o limite por IP, ou retirar `Content-Type` da lista.

### Contrato da API

Tudo em `/api/`, JSON, `Cache-Control: no-store`, nunca CORS. POST exige `Content-Type: application/json` (senão 415), corpo de até 4096 bytes (senão 413) e rejeita campos desconhecidos (400). Se o navegador mandar `Origin`, ele precisa ser a origem do site (senão 403 `origem_invalida`). Erros sempre `{ok:false, code}`.

| Rota | Efeito |
|---|---|
| `GET /api/status` | `{ok, sandbox, sendingEnabled, consentTextVersion}`; a página decide o modo (aviso de teste, cadastro fechado) |
| `POST /api/subscribe` | `{channel, contact, frequency, filters (opcional), consent:true, consentTextVersion}`; responde 202 sempre igual para contato novo, pendente, ativo ou suprimido (sem enumeração). Em modo de teste acrescenta `confirmToken` e `manageToken` |
| `POST /api/confirm` | `{token}` devolve `manageToken`; 400 `token_invalido` para token desconhecido, vencido (48 horas) ou já usado |
| `GET` e `POST /api/manage` | ver e alterar frequência, filtros, troca de contato (o antigo continua ativo até confirmar o novo) e reenvio de confirmação; o contato só volta mascarado |
| `POST /api/unsubscribe` | idempotente; aceita o formato RFC 8058 (`List-Unsubscribe=One-Click`, token na query); GET é 405 para que verificadores de link nunca cancelem |
| `GET /api/sandbox/outbox` | só em modo de teste (senão 404); últimas 50 mensagens falsas |

Códigos: `requisicao_invalida` 400, `token_invalido` 400, `muitas_tentativas` 429 (com `Retry-After`), `origem_invalida` 403, `proibido` 403, `nao_encontrado` 404, `metodo_nao_permitido` 405, `tipo_nao_suportado` 415, `corpo_grande` 413, `envio_desativado` 503, `erro_interno` 500. As respostas de erro 403 e 404 da origem viram `index.html` com status 404 no CloudFront (páginas de erro da distribuição), por isso a API usa 400 para resultados normais e a página nunca interpreta 403, 404 ou 405 como JSON.

### Tabela de assinantes

`concursos-radar-<stage>-subscribers`, sob demanda, chaves `pk` e `sk`, atributo TTL `ttl`, sem PITR (de propósito: restaurar ressuscitaria quem cancelou), produção com RETAIN e preview com DESTROY. Itens: perfil `SUB#<id>/PROFILE` (versão, status, contato só enquanto pendente ou ativo, hash do contato, frequência, filtros, consentimento, janela e ids já enviados), caixa de saída falsa `SUB#<id>/OUT#<msg>`, ponteiro de deduplicação `CONTACT#<hmac>`, token de confirmação `TOK#<sha256>`, supressão `SUPP#<hmac>` (só hash), contadores `RL#...` e, no modo de teste, o pepper gerado. Sem IP de consentimento. Contato em repouso: criptografia padrão da AWS, sem criptografia de aplicação (o contato precisa estar legível para enviar; mitigação: nunca vai para log e é apagado ao cancelar). O token de gerenciamento é `<id>.<HMAC(pepper, id, tokenVersion)>`, nada é guardado, sem validade, revogável ao subir `tokenVersion`; o token de confirmação é aleatório de 256 bits, guardado só como SHA-256, vale 48 horas.

### Resumo agendado, idempotência e retenção

Schedule `cron` no minuto 30 de cada seis horas (00:30, 06:30, 12:30 e 18:30 UTC, depois da coleta). Janelas de 6 horas a partir de 00:00 UTC para `cada-atualizacao`; a janela diária vira às 11:00 UTC (08:00 de Brasília) e a semanal na segunda-feira às 11:00 UTC, então esses resumos saem na rodada das 12:30 UTC. Janela sem novidade fecha sem mensagem; envio que falha deixa a janela aberta e tenta de novo na rodada seguinte. Idempotência: cada perfil guarda `lastWindowId` e até 300 ids já enviados, a janela de busca recua 12 horas para entregar uma vez os editais ingeridos com atraso, e um lease de 10 minutos evita dois envios simultâneos. A entrega é pelo menos uma vez no caso raro de queda logo após o envio. Limite de 20 itens por mensagem mais a linha "+N no site". `editais.json` ausente ou ilegível faz a execução lançar erro (alarme) em vez de fechar janelas.

Retenção: cadastro não confirmado e token vencem em 48 horas (a limpeza pelo TTL ocorre em até 72 e 49 horas, e o resumo apaga os vencidos); ao cancelar, o contato é apagado na hora e o perfil sem contato fica 30 dias só para o segundo cancelamento responder certo; supressão por hash sem prazo; caixa de saída falsa 7 dias; contadores de abuso até 2 dias. Limites de abuso: 5 cadastros por hora por IP (em hash), 500 por hora no total e 3 mensagens de confirmação por contato por dia (acima disso a resposta continua 202 e nada é enviado).

Limite de escala: o resumo lê a tabela com `Scan` filtrado por `sk=PROFILE`, 100 itens por página, aceitável até cerca de 5 mil assinantes; o próximo passo é um índice secundário por janela de vencimento.

### Porta de envio

`Sender` em `src/messaging/`: `FakeSender` (padrão, grava na caixa de saída), `SesSender` e `WhatsAppSender`. A fábrica só devolve os reais quando `SENDING_ENABLED` é exatamente `true` e a configuração completa existe (`EMAIL_FROM`, `WHATSAPP_PHONE_NUMBER_ID`, nomes dos modelos, nome do parâmetro do token); no CDK, `sendingEnabled` exige todas as propriedades juntas ou o synth falha. O modo `SUBSCRIPTION_MODE=sandbox` é só do preview e o CDK falha se aparecer em produção. IAM de menor privilégio: leitura e escrita só na tabela de assinantes, `ssm:GetParameter` só nos parâmetros nomeados, `s3:GetObject` só em `editais.json` no resumo, `ses:SendEmail` só com envio ligado e só na identidade do domínio do remetente.

## Fallback

Se a busca falha, a chave não existe, o token não existe ou a saída é inválida: a fonte `headless` fica `ignorado` ou `erro` em `meta.json`, o `editais.json` anterior permanece byte a byte e a página mostra o aviso de dado velho após 12 horas. Alarme `NoSuccessIn13h` avisa.

## Modelo de dados

`Edital` ganhou os campos opcionais `extracao` (cada campo com `valor`, `confianca`, `status` `confirmado` ou `nao_confirmado`, `trecho` e `pagina`), `extracaoStatus` (`ok`, `parcial`, `nao_extraido`, `pendente`), `extracaoTentativas` e `extracaoMotivo`; o formato antigo sem esses campos continua válido (teste de contrato).

`editais.json` é `{"editais":[Edital]}` (o formato antigo de array simples ainda é lido). `meta.json` traz `generatedAt`, `lastSuccessAt`, `sample`, `banner` opcional e `sources` com status por fonte (`ok`, `erro`, `ignorado`). Contratos em `src/core/schema.ts` (zod), compartilhados pelo pipeline e pelo cliente (teste de contrato `test/unit/web-data.test.ts`).

A tabela DynamoDB `concursos-radar-<stage>-items` tem chave `id`, atributos `hash` e `data` e TTL de 120 dias. O item `lock#pipeline` da mesma tabela é o lock de execução (`owner`, `expiresAt`, `ttl`).

## Classificação

1. Regras por palavra-chave sobre o nome do cargo (`taxonomy/carreiras.json`, ordem é prioridade).
2. O prompt de coleta pede `carreiraId` por cargo, da lista fechada. O ingest só usa esse valor para cargos que nenhuma regra classificou e só se o id está na lista; id inválido vira `outras`. O texto bruto do modelo nunca é gravado.
3. O modo `classify` (prompt separado) existe no script e no pipeline, mas o workflow de coleta chama apenas `collect`.

## Deduplicação

Chave primária por órgão, número e ano do edital e fonte; chave secundária por título normalizado. Prorrogação atualiza `inscricoesAte`. Escritas no DynamoDB são condicionais por hash de conteúdo; conflito é contado, não fatal.

O DynamoDB não é a única memória do que o site serve. Antes de mesclar, os itens do `editais.json` publicado que o armazenamento não conhece são semeados nele (exceto quando `meta.json` marca dados de amostra), então uma tabela vazia ou trocada não faz uma execução bem-sucedida publicar menos itens; só a janela de 30 dias remove itens. Entre fontes, o item do headless não sobrescreve um registro de fonte determinística (só preenche banca, município e vagas ausentes); quando uma fonte determinística confirma um registro criado pelo headless, ela o assume e o `id` permanece.

## Lock contra execuções sobrepostas

A conta real tem cota de concorrência 10 e rejeita qualquer reserva (`ReservedConcurrentExecutions=1` falhou no deploy). A reserva ficou desligada por padrão (só com `-c reservedConcurrency=<número positivo>`). No lugar, `runPipeline` adquire um item de lock condicional (`attribute_not_exists(id) OR expiresAt < :now`) com validade de 360 segundos, maior que o timeout de 5 minutos, e o libera em `finally`. Se o lock está em uso, a execução registra o motivo e sai sem tocar em dados. Um lock de execução que caiu expira sozinho, e o TTL do DynamoDB só faz a limpeza.

## Publicação atômica

Primeiro grava cópias imutáveis em `versions/<timestamp>/`, depois troca os arquivos ao vivo por cópia no servidor (`editais.json`, depois `meta.json`). Falha antes da primeira cópia deixa o ao vivo intocado. Um conjunto vazio ou inválido nunca é publicado.

## Cache e versionamento do site

Problema: sem `Cache-Control` e com nomes fixos, o navegador reaproveitava um `app.js` antigo por frescor heurístico depois de um deploy (ver `docs/ACCEPTANCE.md`, linhas K1 a K7). Escolha: nomes com hash de conteúdo mais cabeçalhos por grupo, em vez de uma response headers policy, porque o hash resolve também o cache do CloudFront e do navegador de uma vez e não depende de regra por caminho.

| Grupo | Arquivos | `Cache-Control` |
|---|---|---|
| páginas | `index.html`, `privacidade.html` e os atalhos `app.js` e `styles.css` | `no-cache` (revalida sempre, o ETag mantém a resposta em 304) |
| assets com hash | `app.<hash>.js`, `styles.<hash>.css` | `public, max-age=31536000, immutable` |
| ícones | `favicon.svg`, `apple-touch-icon.png` (nome fixo) | `public, max-age=86400` |
| dados | `editais.json`, `meta.json` (gravados pelo pipeline) | `public, max-age=60`; o CloudFront guarda por 5 minutos |

`scripts/web-build.ts` calcula o hash (10 hex de SHA-256), reescreve o HTML e grava `<meta name="build">` com o id do build, o mesmo texto vai no bundle (`document.documentElement.dataset.build`). O id é `BUILD_ID` (a CI usa o sha curto do commit) ou o sha curto do HEAD. `app.js` e `styles.css` continuam como atalhos de uma linha que apontam para os arquivos com hash, para páginas antigas ainda em cache. A infraestrutura usa um `BucketDeployment` por grupo (`WEB_CACHE_GROUPS` em `infra/lib/site-stack.ts`): assets e ícones primeiro, páginas por último, com a invalidação `/*` depois das páginas; `prune` fica desligado, então os assets de deploys anteriores continuam para clientes em andamento (a política do bucket libera `app.*.js` e `styles.*.css`) e `editais.json`, `meta.json`, `inbox/` e `versions/` nunca são tocados. A política de cache do CloudFront dos assets tem TTL mínimo 0: quem decide é o `Cache-Control` da origem. O smoke do preview confere cabeçalhos, id do build servido e o id que o navegador executa (`EXPECTED_BUILD`).

## Busca na web para campos faltantes (decisões)

Quando o edital não preenche um campo, um passo de busca tenta achá-lo em fontes públicas. A interface (marca "busca" x "edital") é tratada à parte; aqui ficam as decisões de dados.

1. **Alvos.** Editais já tentados na extração (publicados `parcial` ou `nao_extraido` com pelo menos uma tentativa, ou candidatos com arquivo ou marca de falha de extração no mesmo run) com pelo menos um campo-chave ausente em `extracao` e sem valor legado. No máximo 5 por execução (`MAX_SEARCH_PER_RUN`), uma chamada do modelo por edital. Orçamento por edital: `buscaTentativas` (0 a 3). Depois de 3 resultados, o edital não é mais buscado.
2. **Campos buscados.** `inscricoesDe`, `inscricoesAte`, `dataProva`, `taxaInscricao`, `isencaoDe`, `isencaoAte`, `remuneracao`. Nunca `orgao`, `uf`, `cidades` nem `cargos`, e nunca `id`, `urlOriginal` ou `status`.
3. **Precedência.** A busca só preenche campo ausente em `extracao` e sem valor legado de fonte determinística (`inscricoesDe`, `inscricoesAte` e `cargos[].remuneracao`). Na tela, valor de busca nunca vence valor legado; só extração confirmada do edital vence o legado. Valor do edital, mesmo `nao_confirmado`, nunca é sobrescrito. Uma extração posterior do edital que traga o campo substitui o valor da busca, mesmo `nao_confirmado`. Um valor de busca ainda `nao_confirmado` só é trocado por outro de busca `confirmado`; por isso a seleção o trata como faltante (dentro das 3 tentativas).
4. **Origem.** Cada campo extraído ganha `origem` opcional (`edital` ou `busca`; ausente significa `edital`, o formato antigo) e, na busca, `fonteUrl` (https, até 500 caracteres). `buscaTentativas` e `buscaEm` ficam no edital. `editais.json` antigo continua válido sem nenhum desses campos.
5. **Política de fonte.** Campo sem `fonteUrl` https válida (sem credenciais nem porta) ou sem `trecho` é descartado e o campo fica "Não extraído". Fonte na allowlist (`taxonomy/allowed-hosts.json`) com trecho achado na página baixada e confiança de pelo menos 0,85 pode ser `confirmado`. Fonte fora da allowlist nunca é `confirmado` (confiança limitada a 0,84). Trecho não achado na página, ou página não baixada: `nao_confirmado` com confiança até 0,5. O valor passa pelas mesmas regras de plausibilidade da extração do edital.
6. **Texto da fonte.** Baixado por script determinístico (sem modelo, sem segredos, sem credenciais AWS) para qualquer https público: sem IP, porta, credenciais, `localhost` ou nomes internos, nome que resolve para endereço privado recusado, cada redirecionamento revalidado, `robots.txt` do `ConcursosRadarBot` respeitado, mesmos limites de tamanho e tempo do edital. O texto vai para `inbox/search-text/<sha256(fonteUrl)[:32]>.txt` e a ingestão confere o trecho contra ele.
7. **Arquivo da busca.** `inbox/searches/<chave>.json` com `{id, modelo, dados}` (ou `{id, falha}`), mesmos limites e mesma desconfiança dos arquivos de extração. A ingestão lê só os campos buscados; qualquer outra chave é ignorada.
8. **Falha.** A busca nunca derruba o fluxo nem a publicação (apenas aviso). `extracaoStatus` não muda com a busca, para que a extração do edital continue sendo tentada; valores de busca não contam como dado do edital ao marcar uma tentativa de extração que falhou.
9. **Ferramenta do modelo.** `kiro-cli chat --v3 --no-interactive --trust-tools=web_search`: só a busca na web é confiável, sem `web_fetch` e sem `--trust-all-tools`. O passo roda antes das credenciais AWS, com `env -i` e só a chave do Kiro e o nome do modelo (`KIRO_SEARCH_MODEL`, padrão o modelo de extração).

## Convenções

TypeScript estrito, ESM, imports relativos com `.js`. Interface em português, sem script inline (CSP `default-src 'self'`). Fontes do sistema, um acento verde-azulado, alvos de toque de pelo menos 44 px, texto de pelo menos 16 px, filtros em uma folha inferior na zona do polegar.

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| Entre a cópia de `editais.json` e a de `meta.json` os dois podem divergir por instantes (S3 não tem transação entre objetos) | A ordem é fixa e a página trata `meta` ausente ou antigo; a janela dura milissegundos |
| Um preview só: a URL mostra a última branch implantada | Execuções do preview são serializadas por grupo de concorrência |
| `edu.br` está na allowlist | A lista é um arquivo versionado, fácil de ajustar (D4, D5) |
| O `Scan` do resumo não escala além de cerca de 5 mil assinantes | O limite está documentado; o próximo passo é um índice por janela de vencimento, sem custo fixo novo |
| Entre o envio e a gravação da janela uma queda pode repetir uma mensagem | Entrega pelo menos uma vez, aceita e declarada; a lista de ids já enviados limita a repetição a esse caso raro |
| CloudFront e Function URL não foram exercitados num deploy real nesta rodada | O preview da rodada e o smoke de assinatura (`e2e-preview/smoke.spec.ts`) são a primeira prova; falha leva ao plano alternativo descrito acima |
| A agenda do GitHub atrasa, e é desativada após 60 dias sem atividade em repositório público | `NoSuccessIn13h` mede só a publicação das fontes determinísticas; a coleta headless parada aparece como fonte `headless` em `erro` após 13 horas sem relato (`meta.json`, visível na página). Reativação e execução manual em `docs/RUNBOOK.md`, seção 6 |
| A extração depende de um id de modelo inferido | Variável `KIRO_EXTRACT_MODEL`, modelo de reserva e queda segura para "Não extraído" |
10. **Interface.** O card mostra, por campo vindo da busca, o rótulo "Via busca na web", o link "Fonte: domínio" (só o host aparece no texto; `target="_blank"` e `rel="noopener noreferrer"` como o link do edital) e a nota "confira no edital". O link da fonte nunca contém o texto "edital oficial", para que cada card tenha exatamente um link com esse nome (o do edital). Campo do edital e dado antigo, sem `origem`, não mudam. Em intervalo (inscrições, isenção) com origens mistas, o campo inteiro é marcado como busca. Valor legado de fonte determinística nunca é marcado como busca. Um valor de busca sempre faz o card pedir conferência (`precisaConferir`).
11. **Confirmação da busca.** Para `origem: "busca"`, `confirmado` exige (a) o valor normalizado dentro do trecho (datas em dd/mm/aaaa, "d de mês de aaaa" e aaaa-mm-dd; dinheiro pelos dígitos com separadores pt-BR; intervalos precisam dos dois extremos), senão `nao_confirmado` com confiança até 0,5; e (b) o texto da página baixada citar o órgão (comparação normalizada) ou o número do edital, senão `nao_confirmado` com teto 0,84. A Lambda passa órgão, número e ano do edital para `validateSearch`.
12. **Download da fonte.** `isPrivateAddress` lê o endereço em bytes (IPv4 e IPv6) e só aceita unicast global público; o download usa `node:https` com `lookup` que recusa endereço não público no momento da conexão (`pinnedFetch`), mantendo redirecionamentos manuais, `robots.txt` (lido em fluxo com teto de 500 KB) e limites. `htmlToText` corta o HTML em 2 milhões de caracteres e remove blocos em passada linear. Um valor de busca só vira `confirmado` com âncora de moeda (`R$` ou `reais`) ao lado do número e com a página nomeando o órgão em palavras inteiras e, havendo número de edital, o número com ano. `pinnedFetch` aceita um transporte injetável (`requestImpl`) só para teste.
13. **Limites.** 5 buscas por execução, 3 tentativas por edital, limiar de 0,85 e teto de 0,84 fora da allowlist, 0,5 sem trecho achado. A busca não muda `extracaoStatus`.
