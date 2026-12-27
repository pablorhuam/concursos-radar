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
