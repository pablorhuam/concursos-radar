# Aceite rastreável

Cada linha parte de um trecho exato do pedido do dono. O status é "passou" só quando o comando da coluna "Check" rodou nesta sessão (2026-12-27), passou, e a evidência não ressalva nada. É "parcial" quando o check passou mas a evidência declara uma parte não verificada (estimativa, dado real, serviço real). É "não testado" quando nada foi executado, com o motivo. Uma linha "passou" nunca contém "não testado" ou "estimativa" na evidência (`test/infra/docs.test.ts` recusa).

Execuções desta sessão (saídas completas em `docs/PR_BODY.md` e nos findings da tarefa):

- `npm test`: 20 arquivos, 297 testes, todos passaram.
- `npm run test:e2e`: 57 testes em Chromium real (projetos desktop e iPhone), todos passaram.
- `PREVIEW_URL=https://defla2kt876fq.cloudfront.net EXPECT_SAMPLE=true npm run test:preview`: 4 testes passaram contra o preview publicado.
- `npm run synth`, `npm run check:iac-rules` (3 templates), `npm run scan:secrets` (limpo).

"E2E" aqui é sempre navegador real (Playwright com Chromium). Os testes de `test/` são unitários, de integração ou de infraestrutura, e não são rotulados como E2E.

## "webpage que lista editais recentemente abertos"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| A1 | "webpage que lista editais recentemente abertos" | A página lista os editais recentes, do mais novo ao mais antigo, com cabeçalho, contagem, prazo e link seguro | `e2e/app.spec.ts` grupo "lista", `npm run test:e2e` | passou | 57 passed (desktop e iPhone) |
| A2 | "recente = 30 dias" (ver B1) | Dados reais e contrato: a página lê `{"editais":[...]}` e o formato antigo (array simples) | `test/unit/web-data.test.ts`, `test/integration/pipeline.test.ts` (dados antigos) | passou | `npm test` 297 passed |
| A3 | "webpage que lista editais recentemente abertos" | Página publicada abre no preview e carrega `/`, `styles.css`, `app.js`, `editais.json`, `meta.json` | `npm run test:preview` | passou | `GET https://defla2kt876fq.cloudfront.net/ 200`, `/styles.css 200`, `/app.js 200`, `/editais.json 200`, `/meta.json 200` (4 passed). O preview serve dados de amostra |
| A4 | "webpage que lista editais recentemente abertos" | Estado vazio, erro 500 com nova tentativa, esquema inválido, carregando | `e2e/app.spec.ts` grupo "estados" | passou | 57 passed |
| A5 | "webpage que lista editais recentemente abertos" | Favicon e apple-touch-icon declarados em `index.html` e servidos sem 404 | `e2e/app.spec.ts` grupo "entrega"; `e2e-preview/smoke.spec.ts` | passou | `GET https://defla2kt876fq.cloudfront.net/favicon.svg 200 image/svg+xml`; `GET .../apple-touch-icon.png 200 image/png` |
| A6 | "webpage que lista editais recentemente abertos" | Zero erros de console e de rede, registrando MÉTODO URL STATUS | `Recorder` em `e2e/fixtures/test.ts`; `e2e-preview/smoke.spec.ts` | passou | Log do preview acima: todas as respostas 200, nenhum erro de console |
| A7 | "webpage que lista editais recentemente abertos" | Sem script inline, CSP, nenhuma requisição fora da origem | `e2e/app.spec.ts` grupo "entrega"; cabeçalhos no preview | passou | `e2e-preview/smoke.spec.ts` confere CSP, HSTS e nosniff em `GET /` 200 |
| A8 | "webpage que lista editais recentemente abertos" | Dados reais (não de amostra) publicados em produção | Primeira execução em produção | não testado | Produção não foi implantada (deploy é manual do dono); o preview mostra apenas amostra |

## "filtrando por carreira"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| C1 | "filtrando por carreira" | Várias carreiras ao mesmo tempo (união), contagens refletem UF e esfera, estado na URL e ao recarregar | `e2e/app.spec.ts` grupo "filtros" | passou | 57 passed |
| C2 | "filtrando por carreira" | Edital com vários cargos aparece em cada carreira dos seus cargos | `test/unit/classify.test.ts`, `test/unit/web-data.test.ts` | passou | `npm test` 297 passed |
| C3 | "filtrando por carreira" | Filtro sem resultado mostra "Nenhum concurso com esses filtros" e permite limpar | `e2e/app.spec.ts` ("estados") | passou | 57 passed |
| C4 | "filtrando por carreira" | Teclado: Espaço e Enter, foco visível | `e2e/app.spec.ts` ("filtros") | passou | 57 passed |
| C5 | "filtrando por carreira" | Taxonomia fechada e ajustável, classificação por regras primeiro | `test/unit/classify.test.ts` (29 testes) | passou | `npm test` 297 passed |
| C6 | "filtrando por carreira" | Taxa de "Outras" medida | `outrasRate` em `test/unit/classify.test.ts` | parcial | A função é testada. Não há limite nem alarme sobre a taxa em dados reais: não testado com dados reais |

## "atualizando a lista a cada 6 horas"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| T1 | "atualizando a lista a cada 6 horas" | Schedule `rate(6 hours)` ativo, com retry e DLQ | `test/infra/infra.test.ts` | passou | `npm test` 297 passed |
| T2 | "atualizando a lista a cada 6 horas" | Execução agendada real no AWS invoca a Lambda | Observação no CloudWatch | não testado | Nenhuma execução agendada foi observada nesta sessão |
| T3 | "atualizando a lista a cada 6 horas" | Mostra "Atualizado em dd/mm hh:mm (horário de Brasília)" | `test/unit/format.test.ts`, `e2e-preview/smoke.spec.ts` | passou | Smoke confere o texto no preview |
| T4 | "atualizando a lista a cada 6 horas" | Aviso quando os dados têm mais de 12 horas, sem esconder dado velho; 11h59 não avisa | `e2e/app.spec.ts` ("estados": stale 13h, 11h59) | passou | 57 passed |
| T5 | "atualizando a lista a cada 6 horas" | Deduplicação entre execuções; prorrogação atualiza o prazo | `test/integration/pipeline.test.ts` | passou | `npm test` 297 passed |
| T6 | "atualizando a lista a cada 6 horas" | Falha parcial publica o resto e registra a fonte com erro; retry com espera exponencial | `test/integration/pipeline.test.ts` | passou | `npm test` 297 passed |
| T7 | "atualizando a lista a cada 6 horas" | Falha total mantém o `editais.json` anterior byte a byte | `test/integration/pipeline.test.ts` | passou | `npm test` 297 passed |
| T8 | "atualizando a lista a cada 6 horas" | Publicação atômica (cópia versionada e troca) e itens inválidos nunca publicados | `test/integration/pipeline.test.ts` | passou | `npm test` 297 passed |
| T9 | "atualizando a lista a cada 6 horas" | DLQ de schedule e de falha assíncrona com alarmes; alarme de 13 horas sem sucesso | `test/infra/infra.test.ts` | parcial | Template verificado. Disparo real de alarme: não testado |
| T10 | "atualizando a lista a cada 6 horas" | Execuções não se sobrepõem (lock no DynamoDB com TTL) | `test/integration/pipeline.test.ts` ("pipeline lock"), `test/unit/pipeline-parts.test.ts`, `test/infra/infra.test.ts` | parcial | Sem reserva de concorrência por padrão; lock testado em memória e por mock do cliente DynamoDB. Condição real no DynamoDB: não testado |

## "arquitetura serverless otimizada para custos"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| S1 | "arquitetura serverless otimizada para custos" | Nenhum WAF, NAT, VPC, RDS, API Gateway ou balanceador | `npm run check:iac-rules` (vermelho no fixture proibido, verde nos 3 templates reais) | passou | `check-iac-rules: 3 template(s) passed` |
| S2 | "arquitetura serverless otimizada para custos" | Estimativa de custo itemizada, alvo cerca de US$ 0,40 a 0,80 por mês | `docs/COST.md` | parcial | Documento escrito. É estimativa, não medição: custo real não testado |
| S3 | "arquitetura serverless otimizada para custos" | Teto de US$ 5 com alerta em produção com e-mail | `test/infra/infra.test.ts` | parcial | Template verificado. Alerta real: não testado |
| S4 | "arquitetura serverless otimizada para custos" | Cota da conta (concorrência 10) não impede o deploy | `test/infra/infra.test.ts` (sem reserva por padrão) | parcial | Teste de template passou (sem reserva de concorrência). O preview citado em A3 e P2 foi implantado antes dessa correção e não foi reimplantado: o deploy com a correção é do arquiteto, não testado |
| S5 | "arquitetura serverless otimizada para custos" | Sem ids de conta, segredos ou ARNs com conta no repositório | `npm run scan:secrets`; `git grep` de 12 dígitos | passou | `scan-secrets: N file(s) clean` (ver findings); `git grep` sem resultados |

## "concurso (não licitação)"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| L1 | "concurso (não licitação)" | O prompt de coleta limita a concurso público e processo seletivo, exclui licitação, exige domínios oficiais e janela de 30 dias | `test/integration/headless.test.ts` ("collect prompt restricts...") | passou | `npm test` 297 passed |
| L2 | "concurso (não licitação)" | Só domínios oficiais da allowlist chegam à página; domínio fora é rejeitado | `test/unit/allowlist.test.ts`, `test/integration/headless.test.ts` | passou | `npm test` 297 passed |
| L3 | "concurso (não licitação)" | Resultado real da busca contém só concursos | Execução real do headless | não testado | Execução real do Kiro headless não foi comprovada (sem `kiro-cli` e sem chave na sessão) |

## "recente = 30 dias"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| R1 | "recente = 30 dias" | Dia 30 entra, dia 31 sai, publicação futura não é recente, fronteira de dia em Brasília | `test/unit/recency.test.ts` (13 testes) | passou | `npm test` 297 passed |
| R2 | "recente = 30 dias" | Inscrição encerrada some; inscrição que termina hoje ainda aparece | `test/unit/recency.test.ts` | passou | `npm test` 297 passed |
| R3 | "recente = 30 dias" | A página também esconde itens fora da janela | `e2e/app.spec.ts` ("lista": renderiza recentes e oculta antigos e encerrados) | passou | 57 passed |

## "classificação/coleta usando Kiro headless que tem tool de busca na web"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| H1 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | O script chama o `kiro-cli` só com flags documentadas, `--trust-tools=web_search`, prompt por stdin, nunca `--trust-all-tools`, sem vazar a chave | `test/integration/headless.test.ts` com `kiro-cli` falso | passou | `npm test` 297 passed |
| H2 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | Sem `KIRO_API_KEY` o script recusa (código 3); sem `kiro-cli` falha (código 4) | `test/integration/headless.test.ts` | passou | `npm test` 297 passed |
| H3 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | Saída válida, malformada, com texto hostil, com domínio fora da allowlist e com saída diferente de zero: fallback mantém o JSON anterior e marca a fonte | `test/integration/headless.test.ts` | passou | `npm test` 297 passed |
| H4 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | O prompt de coleta pede `carreiraId` por cargo da lista fechada; o ingest aplica regras primeiro, usa o id só para cargos sem regra e converte id inválido em `outras` | `test/integration/headless.test.ts` ("collect carreiraId...") | passou | Vermelho sem a correção (1 falha) e verde com ela (18 passed) |
| H5 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | Dispatch pela Lambda: sem token, a fonte fica "ignorado" e a execução continua | `test/integration/headless.test.ts`, `test/unit/pipeline-parts.test.ts` | passou | `npm test` 297 passed |
| H6 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | Execução real: autenticação, `web_search` e saída reais do Kiro | Workflow `collect-headless.yml` com `KIRO_API_KEY` | não testado | Sem `kiro-cli` e sem chave na sessão; depende do dono colar o secret |
| H7 | "classificação/coleta usando Kiro headless que tem tool de busca na web" | Coletor do DOU desligado por padrão e respeitando robots.txt e limite de taxa | `test/unit/dou.test.ts`, `test/infra/infra.test.ts` | parcial | `npm test` 297 passed. O parser nunca viu dados reais do DOU: não testado com dados reais |

## "acessível e legível em iPhone"

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| I1 | "acessível e legível em iPhone" | Alvos de toque de pelo menos 44 px, texto visível de pelo menos 16 px, selects com 16 px | `e2e/iphone.spec.ts` (Chromium com viewport e user agent de iPhone 13) | passou | 57 passed |
| I2 | "acessível e legível em iPhone" | Folha de filtros na zona do polegar, Escape fecha e devolve o foco; sem rolagem horizontal em 390 px; safe areas | `e2e/iphone.spec.ts` | passou | 57 passed |
| I3 | "acessível e legível em iPhone" | Sem violações axe sérias ou críticas (WCAG 2.2 AA) em 4 estados | `e2e/app.spec.ts` ("acessibilidade") | passou | 57 passed |
| I4 | "acessível e legível em iPhone" | Captura do preview publicado em desktop e iPhone | `npm run test:preview` grava `preview-screenshots/` (ignorada pelo git) | passou | Vistas nesta sessão: título, linha "Atualizado em", banner escuro de amostra, filtros e cartão; no iPhone o botão "Filtros" fica fixo embaixo |
| I5 | "acessível e legível em iPhone" | Safari real do iOS (câmera não se aplica; layout, safe areas, folha de filtros) | Teste em iPhone real | não testado | Só há Chromium com emulação de iPhone no ambiente |
| I6 | "acessível e legível em iPhone" | Leitor de tela (VoiceOver) | Teste manual | não testado | Não executado; axe e teclado cobrem parte |

## Entrega e pipeline

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| P1 | Regra do dono: pipeline verde antes de "pronto" | Run verde da CI no commit da branch | Workflow `ci.yml` | não testado | Nenhum push foi feito; o arquiteto preenche o link após o push |
| P2 | Regra do dono: preview jogável | URL do preview abre o app da branch | `npm run test:preview` | passou | `https://defla2kt876fq.cloudfront.net` respondeu 200 em todas as requisições (dados de amostra) |
| P3 | Regra do dono: revisão de PR com Kiro headless | Workflow `pr-review.yml` roda e comenta | Run no PR | não testado | Depende do secret `KIRO_API_KEY` e do PR aberto |
| P4 | Regra do dono: deploy de produção definido | Passos, responsável, confirmação e rollback documentados | `docs/RUNBOOK.md`, `test/infra/runbook.test.ts` | parcial | Documentado. Produção não executada: não testado |

## Correções da revisão v1

Cada linha liga um achado da revisão (`.agents/tasks/task-concursos-radar-mvp/2026-12-27-review.md`) ao check que fica vermelho sem a correção e verde com ela.

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| V1 | Revisão v1, item 3: perda de dados | Armazenamento de deduplicação vazio nunca reduz o que o site serve (semeia do `editais.json` publicado; dados de amostra não são semeados) | `test/integration/pipeline.test.ts` ("an empty dedupe store never shrinks published data") | passou | Vermelho sem a correção (2 falhas), verde com ela; ver findings da FEAT-005 |
| V2 | Revisão v1, item 5: fonte não confiável | Item do headless nunca altera status, URL, título, prazo, cargos nem data de um registro de fonte confiável | `test/unit/dedupe.test.ts` ("headless never overrides a trusted-source record") | passou | Vermelho sem a correção (2 falhas), verde com ela |
| V3 | Revisão v1, item 4: inbox e versions públicos | O CloudFront lê só os arquivos da página mais `editais.json` e `meta.json`; `inbox/`, `versions/` e outros prefixos são negados | `test/infra/infra.test.ts` ("what CloudFront can read from the bucket") | parcial | Política do bucket avaliada no template, vermelho e verde. Comportamento real do CloudFront: não testado, depende do redeploy do arquiteto |
| V4 | Revisão v1, itens 1, 6 e 11: confiança da role de preview | Confiança só em `feat/*` e PR do mesmo repositório; só as roles deploy, file-publishing e lookup do bootstrap; Lambda sem acesso ao bucket inteiro | `test/infra/infra.test.ts` (github stack e Lambda role) | parcial | Vermelho e verde no template. Risco residual do bootstrap documentado em `SECURITY.md`. Assume-role real: não testado |
| V5 | Revisão v1, itens 2, 8 e 11: workflows | Kiro roda antes das credenciais AWS, com ambiente mínimo; instalador fixado por versão e checksum; ingest falha em erro da Lambda ou lock; ações fixadas por SHA; revisão de PR sem token de escrita | `test/infra/workflows.test.ts`, `test/unit/workflow-scripts.test.ts` | parcial | Estrutura dos workflows e scripts testada. Execução no GitHub Actions: não testado (nenhum push) |
| V6 | Revisão v1, itens 9 e 10: página com dado hostil | Um item inválido é ignorado com contagem visível; marcação e URL `javascript:` não executam; todos inválidos mostra o erro | `e2e/hostile.spec.ts` (Chromium real), `test/unit/web-data.test.ts` | passou | `npm run test:e2e` e `npm test`, contagens nos findings da FEAT-005 |
| V7 | Revisão v1, item 7: status contra evidência | Nenhuma linha "passou" com evidência "não testado" ou "estimativa" | `test/infra/docs.test.ts` | passou | Teste recusa a linha; as linhas apontadas e S3 viraram "parcial" |

# Assinaturas, filtros e extração (rodada 2, branch `feat/assinaturas-extracao`)

Cada linha desta seção parte de um trecho exato do pedido do dono desta rodada (preservado na redação dele, um detalhe por linha). Mesma regra de status das seções acima. As linhas de CI e de preview ficam "não testado" até a etapa de publicação rodar e atualizá-las. Contagens desta rodada, medidas em 2026-12-28 (as linhas das seções acima citam as contagens da rodada anterior, 297 e 57):

- `npm test`: 36 arquivos, 586 testes, todos passaram.
- `npm run test:e2e`: 137 passaram e 2 foram pulados, em Chromium real (projetos desktop e iPhone 13). Os 2 pulados são capturas de tela que só existem no projeto iPhone.
- `npm run lint`, `npm run typecheck`, `npm run synth`, `npm run check:iac-rules` (3 templates) e `npm run scan:secrets`: passaram nesta rodada.
- Nenhuma mensagem real foi enviada e nenhum deploy foi feito por esta etapa.


## R1: assinatura por e-mail ou WhatsApp

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| N1 | "assinatura para receber por email ou WhatsApp na frequência que o leitor escolher" | Fluxo completo no navegador: assinar, confirmar, gerenciar, receber o resumo e cancelar, por e-mail e por WhatsApp, em desktop e iPhone | `e2e/assinatura.spec.ts` ("e-mail: assinar com os filtros atuais..." e "WhatsApp: número inválido..."), `test/integration/subscriptions.test.ts` ("runs the whole user flow...") | passou | `npm run test:e2e` 137 passed. O servidor do E2E usa o `handleApi` real com armazenamento em memória e o `FakeSender`. `npm test` 586 passed |
| N2 | "o leitor assina escolhendo canal (email ou WhatsApp) e frequência" | Formulário com canal e frequência; contato validado e normalizado (e-mail ASCII, E.164 com +55 para número nacional) | `e2e/assinatura.spec.ts`, `test/unit/subscription-core.test.ts`, `test/unit/web-assinatura.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| N3 | "a cada atualização de 6h, diária, semanal" | Três frequências (`cada-atualizacao`, `diaria`, `semanal`), com janelas e horários documentados (D12) | `test/integration/subscriptions.test.ts` ("diaria: one per day at the 11:00 UTC window, weekly: Monday window...", "cada-atualizacao sends on each 6h run...") | passou | `npm test` 586 passed. Janelas de 6 horas, diária às 11:00 UTC (08:00 de Brasília) e semanal na segunda-feira, enviadas na rodada das 12:30 UTC |
| N4 | "registrando como decisão, não pergunta" | As opções de frequência estão em `PRODUCT.md` como decisão D12, com alternativa descartada e consequência | `test/infra/docs.test.ts` ("PRODUCT.md registers D1 to D19 and the headless decision") | passou | Teste de documento passa; D1 a D19 presentes |
| N5 | "podendo presumivelmente filtrar pelo que lhe interessa" | A assinatura herda os filtros atuais do site e o leitor os edita na gestão | `e2e/assinatura.spec.ts` (teste do fluxo com e-mail: filtros atuais seguem para a assinatura e a gestão os altera) | passou | `npm run test:e2e` 137 passed |
| N6 | "cadastro" | Cadastro (`POST /api/subscribe`) com consentimento obrigatório e resposta uniforme | `e2e/assinatura.spec.ts` ("consentimento é obrigatório e e-mail inválido não chega ao servidor"), `test/integration/subscriptions.test.ts` ("answers 202 with the same body...") | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| N7 | "confirmação/opt-in" | Dupla confirmação: nada é enviado antes do link; cadastro não confirmado expira em 48 horas; o token vale uma vez | `test/integration/subscriptions.test.ts` ("unconfirmed subscribers never receive a digest and expire after 48h", "the confirmation token is valid up to 48h minus 1 ms..."), `e2e/assinatura.spec.ts` ("link de confirmação inválido ou vencido") | passou | `npm test` 586 passed. `npm run test:e2e` 137 passed |
| N8 | "cancelamento/descadastro fácil" | Cancelar com um toque pelo link da mensagem; o contato é apagado na hora; RFC 8058; GET nunca cancela | `e2e/assinatura.spec.ts` (WhatsApp: cancelar com um toque e repetir diz Já cancelada), `test/integration/subscriptions.test.ts` ("unsubscribe purges the contact at once...", "RFC 8058 one-click...") | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| N9 | "gestão da assinatura" | Ver, mudar frequência e filtros, trocar o contato com nova confirmação, reenviar a confirmação e cancelar | `e2e/assinatura.spec.ts` ("trocar contato exige confirmação..."), `test/integration/subscriptions.test.ts` ("changing the contact needs a new confirmation...") | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| N10 | "mecanismo de envio agendado conforme a frequência" | Lambda do resumo agendada 30 minutos depois de cada rodada do pipeline, com DLQ, retry e alarme; resumo idempotente por janela | `test/infra/subscriptions-infra.test.ts` ("schedules the digest 30 minutes after each pipeline slot..."), `test/integration/subscriptions.test.ts` ("is idempotent: a second run in the same window sends nothing") | parcial | `npm test` 586 passed. Template e resumo verificados. Execução agendada real no AWS: não testado |
| N11 | "respeitando os filtros do leitor quando aplicável" | O resumo traz só editais que combinam com os filtros da assinatura, no máximo 20 mais "+N no site", sem repetir | `e2e/assinatura.spec.ts` (o fluxo com e-mail inclui e exclui órgãos no resumo real), `test/integration/subscriptions.test.ts` ("caps a digest at ... items...") | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |

## R2: filtros

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| F1 | "filtro por cargo, nível, escolaridade, cidade, estado e órgão" | Os seis filtros existem e combinam entre si | `e2e/filtros-campos.spec.ts` ("combined: nível + estado + órgão + cargo narrow the list..."), `test/unit/web-filters.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| F2 | "cargo" | Busca por cargo sem acento e sem maiúsculas; todas as palavras precisam casar | `e2e/filtros-campos.spec.ts` ("cargo alone...") | passou | `npm run test:e2e` 137 passed |
| F3 | "nível" | Filtro de nível com OU interno, derivado também dos textos "Nível técnico" e "Ensino médio" | `e2e/filtros-campos.spec.ts` ("nível alone...") | passou | `npm run test:e2e` 137 passed |
| F4 | "escolaridade" | Filtro de escolaridade | `e2e/filtros-campos.spec.ts` ("escolaridade alone") | passou | `npm run test:e2e` 137 passed |
| F5 | "cidade" | Cidade depende do estado e vem da extração confirmada e do município legado | `e2e/filtros-campos.spec.ts` ("cidade depends on estado...") | passou | `npm run test:e2e` 137 passed |
| F6 | "estado" | Filtro de estado (UF) com contagens | `e2e/filtros-campos.spec.ts` ("combined..." e "cidade depends on estado...") | passou | `npm run test:e2e` 137 passed |
| F7 | "órgão" | Filtro de órgão sem acento e sem maiúsculas; contagens seguem os outros filtros | `e2e/filtros-campos.spec.ts` ("órgão alone, from the URL...") | passou | `npm run test:e2e` 137 passed. O órgão é um seletor nativo, sem busca própria por digitação |
| F8 | "além do filtro por carreira já existente, todos combináveis" | Os novos filtros combinam com carreira e esfera | `e2e/filtros-campos.spec.ts` ("combines with the existing carreira and esfera filters") | passou | `npm run test:e2e` 137 passed |
| F9 | "estado na URL" | O estado dos filtros fica na URL e sobrevive ao recarregar; valores hostis na URL são ignorados | `e2e/filtros-campos.spec.ts` ("combined...URL survives reload", "hostile and invalid values in the URL...") | passou | `npm run test:e2e` 137 passed |
| F10 | "contagens quando fizer sentido" | Contagens nas opções e nos chips seguem os outros filtros | `e2e/filtros-campos.spec.ts` ("órgão alone...", "combined..."), `test/unit/web-filters.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| F11 | "estados vazio/erro" | Estado vazio ("Nenhum concurso com esses filtros") e estado de erro intactos com os novos filtros | `e2e/filtros-campos.spec.ts` ("empty state from the new filters", "error state is unchanged") | passou | `npm run test:e2e` 137 passed |
| F12 | "acessibilidade/iPhone como antes" | axe sem violações sérias ou críticas nos estados novos; controles novos com 44 px e 16 px na folha de filtros do iPhone | `e2e/filtros-campos.spec.ts` (grupo de acessibilidade), `e2e/iphone.spec.ts` ("new filter controls...") | parcial | `npm run test:e2e` 137 passed em Chromium com viewport e user agent de iPhone 13. Safari real do iOS e VoiceOver: não testado (ver I5 e I6) |

## R3: campos do edital

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| D1 | "por edital, fácil ver" | Cada cartão mostra um bloco com os cinco itens, em português do Brasil, legível sem depender de cor | `e2e/filtros-campos.spec.ts` ("a fully extracted edital shows the five items...", "the block is readable without colour...") | passou | `npm run test:e2e` 137 passed |
| D2 | "datas de inscrição" | Início e fim das inscrições no bloco do cartão | `e2e/filtros-campos.spec.ts` (edital totalmente extraído), `test/unit/web-campos.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| D3 | "data da prova" | Data da prova (dia ou período) no bloco do cartão | `e2e/filtros-campos.spec.ts`, `test/unit/web-campos.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| D4 | "taxa de inscrição" | Taxa em R$ (mínimo e máximo; taxa zero aparece como gratuita) | `e2e/filtros-campos.spec.ts`, `test/unit/web-campos.test.ts`, `test/unit/extraction.test.ts` ("taxa may be zero...") | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| D5 | "período de isenção da taxa" | Período de isenção no bloco do cartão | `e2e/filtros-campos.spec.ts`, `test/unit/web-campos.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| D6 | "remuneração" | Faixa de remuneração em R$, sem quebra de linha dentro do valor | `e2e/filtros-campos.spec.ts`, `test/unit/web-campos.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| D7 | "formatação clara (datas, R$)" | Datas dd/mm/aaaa e valores em R$; faixa legível no iPhone | `test/unit/web-campos.test.ts`, `e2e/filtros-campos.spec.ts`; capturas de 390 px | parcial | `npm run test:e2e` 137 passed. `npm test` 586 passed. Capturas do iPhone 5, 6 e 7 foram vistas na implementação; as do desktop 5 a 8 e a do iPhone 8 não foram conferidas: não testado |
| D8 | "indicação honesta quando um campo não foi extraído (nunca inventar valor)" | "Não extraído", "Não confirmado" com link para o edital e "Extração em andamento"; dados antigos sem extração renderizam como antes | `e2e/filtros-campos.spec.ts` ("unconfirmed values...", "partial extraction...", "extraction failed...", "old data without any extraction field...", "pending extraction...") | passou | `npm run test:e2e` 137 passed |

## R4: extração com Kiro headless

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| X1 | "Kiro headless baixa o edital" | Download determinístico (script, sem modelo e sem credenciais AWS), porque o `web_fetch` do Kiro só lê `text/html` | `test/unit/fetch-edital-text.test.ts`, `test/infra/workflows.test.ts` (ordem dos passos) | parcial | `npm test` 586 passed. `pdftotext` foi simulado: PDF real não testado (ver X16) |
| X2 | "PDF/HTML oficial" | Só PDF e HTML, https, até 15 MB e 30 s; outros tipos recusados com motivo | `test/unit/fetch-edital-text.test.ts` ("only PDF and HTML are read...", "an oversized body...") | passou | `npm test` 586 passed |
| X3 | "respeitando robots.txt/termos e allowlist" | `robots.txt` do host respeitado (erro do servidor conta como proibido, ausente como permitido), host da allowlist em cada redirecionamento, http recusado | `test/unit/fetch-edital-text.test.ts` ("robots.txt: ...", "refuses a host outside the allowlist...", "a redirect to a non-allowlisted host...") | parcial | `npm test` 586 passed. `robots.txt` e termos de hosts reais do governo: não testado |
| X4 | "extrai essas informações com confiança alta" | Cinco campos mais cargo, nível, escolaridade, cidade, estado e órgão, com confiança por campo e publicação só acima do limiar | `test/unit/extraction.test.ts`, `test/integration/extraction.test.ts` ("valid extraction: confirmed fields are published...") | parcial | `npm test` 586 passed. Testes com `kiro-cli` falso. Execução real com modelo e editais reais: não testado |
| X5 | "modelo de maior precisão (não precisa ser o último, mas capaz)" | `claude-opus-5.5` com reserva `claude-sonnet-5.5`, trocável por `KIRO_EXTRACT_MODEL`; ids 5.5 inferidos | `test/unit/headless-extract.test.ts` ("runs one call per document with --model...", "a rejected primary model falls back...") | parcial | `npm test` 586 passed. Aceitação do id pelo Kiro real: não testado (a documentação traz literalmente só `claude-opus-4.8`) |
| X6 | "escolha e documente o modelo e o custo/créditos estimados" | Modelo, multiplicadores, alternativas e créditos por mês, com fonte e data | `DESIGN.md` ("Decisão: modelo da extração"), `docs/COST.md` (extração) | parcial | Documentado com fonte e data de acesso (2026-12-28). Créditos são estimativa, não medidos: a linha `Credits` do primeiro run mede |
| X7 | "confiança/validação por campo" | Cada campo tem valor, confiança, status confirmado ou não confirmado e trecho; um campo ruim não derruba os outros | `test/unit/extraction.test.ts` ("one bad field does not discard the others", "status: parcial when a key field is missing...") | passou | `npm test` 586 passed |
| X8 | "schema, plausibilidade de datas/valores" | Esquema zod, datas dentro da janela e em ordem, taxa de 0 a 1000, remuneração de 500 a 100000, UF entre as 27, texto sem marcação | `test/unit/extraction.test.ts` ("dates: ...", "money: ...", "UF must be one of the 27 valid values", "text fields: ...") | passou | `npm test` 586 passed |
| X9 | "citação/trecho-fonte quando possível" | O trecho citado precisa aparecer no texto baixado (espaços normalizados), senão a confiança vira no máximo 0,5; guarda até 300 caracteres | `test/unit/extraction.test.ts` ("a quote that is not in the document caps confidence at 0.5...", "stores at most 300 characters of the quote") | passou | `npm test` 586 passed |
| X10 | "limiar para publicar vs. marcar como não confirmado" | Limiar 0,85: 0,85 confirma e 0,84 não; abaixo disso o valor sai como "Não confirmado" | `test/unit/extraction.test.ts` ("threshold boundary: 0.85 confirms, 0.84 does not"), `test/integration/extraction.test.ts` ("partial: hallucinated quote and low confidence...") | passou | `npm test` 586 passed |
| X11 | "fallback quando não extrair" | Falha do documento ou do modelo marca `nao_extraido`; o modelo de reserva cobre id recusado; texto hostil entra como dado, sem ferramentas | `test/integration/extraction.test.ts` ("invalid output...", "injection-laden output cannot change id, url..."), `test/unit/headless-extract.test.ts` ("a hostile document is passed as data only...") | passou | `npm test` 586 passed. O modelo roda com `--trust-tools=` vazio |
| X12 | "campo ausente sinalizado na UI, link oficial" | "Não extraído" com o link único "Ver edital oficial" no cartão (destacado quando falta campo; ver E1) | `e2e/filtros-campos.spec.ts` ("extraction failed...", "partial extraction...") | passou | `npm run test:e2e` 149 passed |
| X13 | "retry/reprocessamento" | Até 3 tentativas por edital, voltando à fila na execução seguinte; falha do `kiro-cli` não gasta tentativa | `test/integration/extraction.test.ts` ("reprocessing: a nao_extraido edital is picked again until its 3 attempts are used"), `test/unit/extraction.test.ts` ("failed attempts count...") | passou | `npm test` 586 passed |
| X14 | "sem derrubar a publicação" | Nenhuma falha de extração impede a publicação dos editais coletados | `test/integration/extraction.test.ts` ("total extraction failure (no extraction files at all) still publishes the collected editais") | passou | `npm test` 586 passed |
| X15 | "os que alimentam os filtros do item 2: cargo, nível, escolaridade, cidade, estado, órgão" | Os campos de filtro vêm da extração confirmada, e a extração nunca sobrescreve `id`, URL, status nem campos legados | `test/unit/extraction.test.ts` ("fills extracao and status and never touches identity or legacy fields"), `e2e/filtros-campos.spec.ts` (cidade e nível) | passou | `npm test` 586 passed. `npm run test:e2e` 137 passed |
| X16 | "Kiro headless baixa o edital e extrai essas informações com confiança alta, usando modelo de maior precisão" | Execução real no GitHub Actions com `KIRO_API_KEY`, `pdftotext` e editais reais | Workflow `collect-headless.yml` (execução manual) | não testado | Sem `kiro-cli`, sem chave e sem `pdftotext` na sessão. O workflow está pronto e depende do dono cadastrar o secret `KIRO_API_KEY` (ver `docs/RUNBOOK.md`) |

## Provedor, LGPD e envio real

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| G1 | "plano de provedor/custo" | Comparação de SES, WhatsApp direto e provedores (Twilio, Infobip) com preços datados e citados | `docs/COST.md` ("Custo adicional de assinaturas e envios") | parcial | Preços do SES, da Meta (Brasil), da Twilio e da Infobip lidos em 2026-12-28 com URL citada. Zenvia, Gupshup e o preço em dinheiro do crédito Kiro: não verificado e não testado |
| G2 | "custo estimado por mensagem/assinante e premissas" | Tabela por assinantes (100, 1000, 5000) e por canais, com premissas explícitas | `docs/COST.md` | parcial | Tabela calculada e conferida por script de aritmética. É estimativa: o custo real de mensageria não foi testado |
| G3 | "opt-in explícito" | Caixa de consentimento desmarcada, envio desabilitado sem ela, dupla confirmação | `e2e/assinatura.spec.ts` ("consentimento é obrigatório..."), `test/integration/subscriptions.test.ts` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| G4 | "finalidade" | Finalidade única declarada na tela de assinar e na página de privacidade | `e2e/assinatura.spec.ts` (finalidade e link de privacidade), `test/unit/web-privacidade.test.ts`, `docs/LGPD.md` | passou | `npm run test:e2e` 137 passed. `npm test` 586 passed |
| G5 | "base legal" | Consentimento (art. 7º, I), versão do texto `2026-01` guardada | `test/unit/web-privacidade.test.ts` ("covers purpose, legal basis, retention, rights and security"), `docs/LGPD.md` | passou | `npm test` 586 passed |
| G6 | "retenção" | 48 horas (cadastro pendente), 30 dias (perfil cancelado), 7 dias (caixa de saída falsa), hash de supressão sem prazo e contadores até 2 dias, iguais no código, na página e em `docs/LGPD.md` | `test/unit/web-privacidade.test.ts` ("numbers match the code"), `test/infra/docs.test.ts` ("LGPD.md covers every owner item and its numbers match the code") | passou | `npm test` 586 passed |
| G7 | "descadastro" | Um toque em toda mensagem; `List-Unsubscribe` com clique único (RFC 8058) | `test/integration/subscriptions.test.ts` ("RFC 8058 one-click..."), `test/unit/messaging.test.ts` | parcial | `npm test` 586 passed. O cabeçalho é montado no `SesSender` com cliente simulado. Entrega a um provedor de e-mail real: não testado |
| G8 | "direitos do titular" | Acesso, correção, revogação e eliminação do contato pela página de gerenciamento; demais pedidos pelo canal de contato (15 dias); controlador e contato como decisão D19 | `e2e/assinatura.spec.ts` (gerenciar), `test/unit/web-privacidade.test.ts` ("names the controller and the interim contact path..."), `docs/LGPD.md` | parcial | `npm run test:e2e` 137 passed. `npm test` 586 passed. Portabilidade e eliminação do perfil inteiro dependem do canal de contato do dono, fluxo humano: não testado |
| G9 | "minimização" | Só contato, frequência, filtros, consentimento e ids enviados; sem nome e sem IP junto do consentimento; contato fora dos logs | `test/integration/subscriptions.test.ts` ("no contact value reaches the logs...", "stores only the hash of the confirmation token...") | passou | `npm test` 586 passed. O teste de log fica vermelho quando um contato vaza |
| G10 | "segurança dos dados de contato" | Token só em hash, HMAC com segredo, IAM de menor privilégio sem curinga, criptografia em repouso padrão da AWS | `test/infra/subscriptions-infra.test.ts` ("IAM is least privilege..."), `test/unit/subscription-tokens.test.ts` | parcial | `npm test` 586 passed. Permissões e criptografia no AWS real: não testado |
| G11 | "NÃO envie nada real (nem email nem WhatsApp, nem para teste com endereço/número real) sem aprovação do dono" | Nenhuma mensagem real foi enviada por esta branch; os testes usam `FakeSender` e contatos fictícios (`example.invalid`, `+15555550123`) | `test/integration/subscriptions.test.ts` ("with the default FakeSender no real message exists anywhere"), `npm run scan:secrets` | passou | `npm test` 586 passed. Nenhum cliente real de SES ou de WhatsApp é construído sem `SENDING_ENABLED` literal `true` |
| G12 | "provedor atrás de flag/mock/sandbox e testes com fakes" | `SENDING_ENABLED=false` por padrão em todos os ambientes; o preview roda em modo de teste com caixa de saída falsa | `test/infra/subscriptions-infra.test.ts` ("sending is OFF by default in every stage", "sandbox can never be turned on in prod"), `test/unit/subscription-lambdas.test.ts` ("builds the FakeSender when SENDING_ENABLED is absent or false...") | passou | `npm test` 586 passed |
| G13 | "o envio real só liga após aprovação e cadastro de credenciais pelo dono (só nomes de secrets)" | Checklist de nomes e ordem para ligar o envio real, com o portão de aprovação do dono | `docs/RUNBOOK.md`, `test/infra/runbook.test.ts` | parcial | `npm test` 586 passed. Documentado; o envio real nunca foi ligado: não testado |
| G14 | "NÃO envie nada real (nem email nem WhatsApp, nem para teste com endereço/número real) sem aprovação do dono" | Entrega real por SES e por WhatsApp | Envio real, só depois da aprovação do dono | não testado | Proibido sem aprovação do dono; nada foi enviado |

## Documentação, custo, PR e preview

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| M1 | "Atualize PRODUCT.md, DESIGN.md, SECURITY.md e CONSTRAINTS.md cobrindo as novas funcionalidades" | Os quatro arquivos cobrem assinatura, filtros, campos, extração, API, ameaças e limites novos | `test/infra/docs.test.ts` ("PRODUCT.md registers D1 to D19 and the headless decision", "the new sections exist in the four principle documents") | passou | `npm test` 586 passed |
| M2 | "sem nenhuma pergunta pendurada (decida e registre; limitação com mitigação quando algo depender de aprovação/credencial)" | Nenhuma seção "Perguntas abertas", nenhum sinal de pergunta nos documentos e toda limitação com mitigação | `test/infra/docs.test.ts` ("has no open-questions section...", "has no em dash, no question mark...") | passou | `npm test` 586 passed |
| B1 | "Mantenha arquitetura serverless de custo mínimo e atualização a cada 6h" | Sem WAF, NAT, VPC, RDS, API Gateway nem balanceador nos 3 templates; schedule de 6 horas intacto | `npm run check:iac-rules`, `test/infra/infra.test.ts` | passou | `check-iac-rules: 3 template(s) passed`; testes de infraestrutura do schedule de 6 horas passam |
| B2 | "estime o custo mensal adicional (assinaturas, envios, extração com modelo de maior precisão) e o impacto no teto" | Aumento da conta AWS, mensageria por cenário e extração, com impacto no teto de US$ 5 | `docs/COST.md` | parcial | É estimativa, não medição: AWS cerca de US$ 0,30 a 0,60 a mais; só e-mail cabe no teto até cerca de 900 assinantes; WhatsApp passa do teto. Custo real: não testado |
| Q1 | "PR com CI verde citado (link do PR, workflow/run, commit)" | Run verde da CI no commit da branch | Workflow `ci.yml` no PR empilhado | não testado | Nenhum push foi feito: o orquestrador preenche o link do run depois do push. Local: 586 testes, 137 E2E passaram (ver Q4) |
| Q2 | "pode ser o PR #1 atualizado ou novo PR empilhado, explicando a escolha" | PR empilhado com base `feat/mvp` e a escolha explicada | `docs/PR_BODY_2.md` | parcial | Texto escrito. O PR ainda não foi aberto: não testado |
| Q3 | "preview na AWS atualizado e testado por você (novos filtros, campos do edital, fluxo de assinatura em modo sem envio)" | Preview da branch publicado, aberto e exercitado: filtros, campos, assinatura em modo de teste | `e2e-preview/smoke.spec.ts` (`npm run test:preview`) mais roteiro avulso em Chromium real (desktop e iPhone 13 emulado) | parcial | Stack `concursos-radar-preview` implantada em 2026-12-28 após `cdk diff` sem substituição de tabela, bucket ou distribuição; amostra reposta (12 editais, `sample=true`). `npm run test:preview` com `EXPECT_SAMPLE=true`: 8 passaram (desktop e iPhone). Roteiro avulso: filtros combinados com URL mantida após recarregar, os cinco campos em 12 de 12 cards com "Não extraído", assinar, confirmar, gerenciar e cancelar por e-mail e por WhatsApp, favicon e apple-touch-icon 200, zero erros de console e de rede (lista MÉTODO URL STATUS guardada). Lambdas com `SENDING_ENABLED=false` e `SUBSCRIPTION_MODE=sandbox`; zero ocorrências dos contatos fictícios nos logs da Lambda da API. Não testado: Safari em iPhone real, leitor de tela, extração real pelo modelo, envio real e produção |
| Q4 | "evidência do verificado e do não verificado" | Esta tabela, com cada linha em passou, parcial ou não testado e a evidência | `test/infra/docs.test.ts` ("ACCEPTANCE.md quotes the owner's phrases exactly and every row has a status") | passou | `npm test` 586 passed |

## Correção: link de edital oficial duplicado (bug relatado pelo dono)

Pedido do dono, preservado: "Bug relatado pelo dono com print no concursos-radar: o botão de edital oficial aparece duas vezes em cada publicação, exceto a primeira ('Ver no edital oficial' e 'Ver edital oficial')." No preview, 12 links "Ver edital oficial" e 11 links "Ver no edital oficial" em 12 cards. Causa raiz: `card()` sempre anexava o link do MVP e `camposBlock()` anexava um segundo link quando um campo precisava de conferência; o primeiro card da amostra é totalmente extraído e por isso tinha um só. Correção na origem: o link de `camposBlock()` foi removido, sem CSS para esconder; o link único recebe a classe `conferir` (borda de alerta) quando há campo a conferir.

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| E1 | "o botão de edital oficial aparece duas vezes em cada publicação, exceto a primeira" | Nenhum card tem dois links de edital oficial; a orientação "Confira no edital", "Não confirmado" e "Não extraído" continua e aponta para o link único do card | `e2e/edital-link.spec.ts` (3 testes, desktop e iPhone) e `e2e/filtros-campos.spec.ts` ("unconfirmed values...", "extraction failed...", "old data without any extraction field...") | passou | Vermelho antes: `evidence/dup-link-red.txt`, 6 de 6 testes falharam, contagem 2 em Tribunal Regional Exemplo, Prodesp Exemplo, Secretaria de Saude de Sao Paulo e Policia Civil de Minas Gerais (parcial, não confirmado, legado e falha de extração), 1 nos outros dois. Verde depois: `evidence/dup-link-green.txt`, 6 passaram. `npm run test:e2e` 149 passed |
| E2 | "um único botão/link de edital oficial por card (mantenha um só rótulo consistente, com nome acessível identificando o órgão e abertura em nova aba), em todos os cards incluindo o primeiro e também com filtros aplicados" | Exatamente 1 link por card em todos os cards renderizados, rótulo "Ver edital oficial", nome acessível "Ver edital oficial de {órgão}, abre em nova aba", `href` igual à `urlOriginal`, `target="_blank"` e `rel="noopener noreferrer"`; sem filtros, com filtros da URL (`uf=DF&nivel=superior`, `uf=SP`, `nivel=superior`) e com clique no chip Jurídica | `e2e/edital-link.spec.ts`; alvo de toque de 44 px no iPhone em `e2e/iphone.spec.ts` ("the five-field block and its official link...") | parcial | Mensagem de falha lista órgão e contagem por card. Verde em desktop e iPhone: `evidence/dup-link-green.txt`. Safari em iPhone real: não testado |
| E3 | "Reproduzi agora no preview https://defla2kt876fq.cloudfront.net : 12 concursos" | O smoke da URL pública conta exatamente 1 link por card, sem filtros e com `nivel=superior&uf=DF`, com `target` e `rel` | `e2e-preview/smoke.spec.ts` ("preview: exactly one official-edital link per card...") | passou | Rodado contra a URL pública depois do deploy do commit 1b1901b (ver K1) |
| E4 | Regra do dono: shift left ao corrigir erro de agente (o dono foi o primeiro detector) | Check criado no nível E2E em navegador real, que falha sem a correção e passa com ela | `e2e/edital-link.spec.ts`, `e2e-preview/smoke.spec.ts` | passou | Escapou porque os testes contavam o link por nome em cards isolados (`getByRole` dentro de um card, `toHaveCount(0)` para o link novo no card completo), nunca por card na lista inteira, e o primeiro card da amostra, o único totalmente extraído, escondia o problema. O check novo conta por card em toda a lista, com filtros, e roda em todo PR na CI. Red e green em E1 |

## Correção: o navegador do dono ainda rodava o app.js antigo depois do deploy

Pedido do dono, preservado: "Verifiquei o preview agora neste navegador (reload e https://defla2kt876fq.cloudfront.net/ com o parâmetro v=a92964c): ainda aparecem 11 links 'Ver no edital oficial' além dos 12 'Ver edital oficial', ou seja, o dono ainda veria o bug." Causa confirmada com evidência: o servidor já entregava o JS novo (0 ocorrências de "Ver no edital oficial" em contexto novo), mas `index.html`, `app.js` e `styles.css` saíam sem `Cache-Control` e com nome fixo. Sem o cabeçalho, o navegador aplica frescor heurístico (cerca de 10 por cento da idade desde `Last-Modified`) e reaproveita o `app.js` velho sem consultar o servidor; o parâmetro de URL mudava só o endereço da página, não o do JS. Não era cache do CloudFront (a invalidação `/*` já existia e o servidor tinha os bytes novos) nem deploy não propagado. O smoke não via isso porque abre um navegador novo a cada vez e nunca conferia qual build ou quais cabeçalhos a URL servia.

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| K1 | "ainda aparecem 11 links 'Ver no edital oficial' além dos 12 'Ver edital oficial', ou seja, o dono ainda veria o bug" | Em contexto novo, na URL pública: 12 cards, 12 links "Ver edital oficial", 0 "Ver no edital oficial", 1 por card, sem filtro e com `nivel=superior&uf=DF` e `carreira=saude`, em desktop e iPhone 13, sem resposta 400 ou mais | `e2e-preview/smoke.spec.ts` ("preview: exactly one official-edital link per card...") | passou | Depois do deploy do commit 1b1901b, desktop e iPhone: `/` 12 cards, 12 e 0; `nivel=superior&uf=DF` 2, 2 e 0; `carreira=saude` 3, 3 e 0; 12 de 12 testes do smoke passaram (`evidence/cache-green-smoke-after-deploy.txt`) |
| K2 | "Pode ser cache do CloudFront/navegador ou deploy não propagado. Investigue e corrija na origem" | Causa confirmada ou refutada com execução | `e2e/cache-versioning.spec.ts` (caso BEFORE) e `curl -sI` | passou | Cache heurístico do navegador sobre `app.js` sem `Cache-Control`: no caso BEFORE o mesmo contexto roda o build antigo depois da troca de versão, com a página em outra URL. CloudFront e deploy refutados: servidor com 0 ocorrências do texto antigo |
| K3 | "ajuste os headers/versionamento para o preview (e produção futura) não servir JS velho após deploy" | Preview: HTML `no-cache`, JS e CSS com hash e `immutable`, ícones `max-age=86400`, dados `max-age=60`; o navegador roda o build novo na visita seguinte | `test/infra/cache-headers.test.ts`, `e2e/cache-versioning.spec.ts` (caso AFTER), `e2e-preview/smoke.spec.ts` ("preview serves THIS build...") | passou | Red: 10 testes de infraestrutura falham sem `cacheControl` e o caso AFTER falha sem `no-cache` nas páginas. Green: 15 testes de infraestrutura, 2 de navegador e o smoke público. Headers reais depois do deploy em `evidence/cache-headers-after.txt` |
| K4 | "(e produção futura)" | A mesma IaC serve produção | `test/infra/cache-headers.test.ts` (roda para `preview` e `prod`), `npm run synth`, `npm run check:iac-rules` | parcial | Template de produção testado e sintetizado; implantação em produção: não testado (proibida nesta tarefa, o deploy de produção é manual pelo dono) |
| K5 | "invalide o cache do CloudFront para os assets alterados" | Invalidação depois de publicar as páginas | `test/infra/cache-headers.test.ts` ("uploads the assets before the pages...") | passou | O `BucketDeployment` das páginas invalida `/*` depois dos assets; `x-cache: RefreshHit` e bytes novos logo após o deploy |
| K6 | "Atualize o smoke E2E do preview se ele não pegava cache velho (shift left: o check deve falhar se a URL pública servir a versão duplicada)" | O smoke falha se a URL servir outro build, outro `Cache-Control` ou o texto antigo | `e2e-preview/smoke.spec.ts`, `test/infra/workflows.test.ts` (BUILD_ID e EXPECTED_BUILD) | passou | Red: contra a URL pública antes do redeploy o teste novo falhou em `cache-control` ausente em `/` (`evidence/cache-red-smoke-before-deploy.txt`); com `EXPECTED_BUILD=a92964c` depois do deploy falha por build diferente (`evidence/cache-smoke-wrong-build-fails.txt`); green com 1b1901b. Escapou porque o smoke abria contexto novo e nunca conferiu versão nem cabeçalhos; o dono foi o primeiro detector de novo |
| K7 | "CI verde citado se houver novo commit, sem merge" | Run verde da CI e do preview no commit novo | `ci.yml` e `preview-deploy.yml` | não testado | Nenhum push foi feito: o orquestrador publica e cita o run. Local: lint, typecheck, `npm test`, `npm run test:e2e`, `synth`, `check:iac-rules` e `scan:secrets` verdes |

## Coleta real sem token de dispatch (rodada de preparação)

Pedido do dono, preservado: "deixando só o secret KIRO_API_KEY para ele colar na tela do GitHub. Não peça nem exponha valor de secret, e não ative envio real de e-mail/WhatsApp."

| ID | Trecho exato do dono | Critério | Check (arquivo/comando) | Status | Evidência |
|---|---|---|---|---|---|
| W1 | "deixando só o secret KIRO_API_KEY para ele colar na tela do GitHub" | A coleta a cada 6 horas não exige token do GitHub na AWS: `collect-headless.yml` tem `schedule` e `workflow_dispatch`, o alvo vem das variáveis `COLLECT_BUCKET` e `COLLECT_FUNCTION` | `test/infra/workflows.test.ts` ("collect-headless schedules itself every 6 hours...") | parcial | Teste de workflow passa. A execução real depende de `KIRO_API_KEY` e do dono: não testado |
| W2 | "Não peça nem exponha valor de secret" | Nenhum valor de secret, ARN com conta ou id de conta no repositório | `npm run scan:secrets`, `test/infra/runbook.test.ts` ("no 12-digit ids") | passou | Varredura limpa |
| W3 | "não ative envio real de e-mail/WhatsApp" | `SENDING_ENABLED` segue `false` em todos os estágios | `test/infra/subscriptions-infra.test.ts` | passou | Teste existente segue verde; a Lambda do preview implantada mantém `SENDING_ENABLED=false` (conferido na AWS) |
| W4 | "Confira se a stack de preview/prod está pronta para coleta real" | A role de coleta alcança o inbox e a Lambda do preview e da produção, só da `main` | `test/infra/infra.test.ts` ("collect role can only put inbox objects...") | passou | Template testado e sintetizado; a aplicação na AWS consta no relatório da tarefa |
| W5 | "sem alarme falso" (ordem do orquestrador: sem token, o disparo fica ignorado) | Sem token, a Lambda não sobrescreve o status do headless gravado pelo último ingest | `test/integration/headless.test.ts` ("collect mode without a dispatch token keeps the headless status...") | passou | Red: status `ignorado` sobrescrevia `ok`; green depois da correção em `src/pipeline/handler.ts` |

