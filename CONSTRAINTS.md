# CONSTRAINTS.md

> Decisões aprovadas pelo dono em 2026-12-27. Linha de base medida em 2026-12-27 e remedida em 2026-12-28 (rodada de assinaturas e extração; os novos limites aguardam confirmação do dono na revisão do PR).

## Barra de qualidade

| Checagem | Comando |
|---|---|
| Lint | `npm run lint` |
| Tipos | `npm run typecheck` |
| Testes unitários, de integração e de infraestrutura | `npm test` |
| E2E em Chromium real (desktop e viewport iPhone, com axe WCAG 2.2 AA) | `npm run test:e2e` |
| Síntese do CDK | `npm run synth` |
| Regra estática de IaC (sem WAF, NAT, VPC, RDS, API Gateway, balanceador) | `npm run check:iac-rules` |
| Varredura de segredos e ids de 12 dígitos | `npm run scan:secrets` |
| Smoke do preview publicado, com filtros, campos e assinatura em modo de teste | `PREVIEW_URL=<SiteUrl> npm run test:preview` |
| Cache e versão publicada: `Cache-Control` das páginas (`no-cache`) e dos assets com hash (`immutable`), id do build servido igual ao esperado, 1 link de edital oficial por card em contexto novo | `PREVIEW_URL=<SiteUrl> EXPECTED_BUILD=<sha curto> npm run test:preview` (teste "preview serves THIS build"), `test/infra/cache-headers.test.ts`, `e2e/cache-versioning.spec.ts` |
| Extração: validação por campo, limiar 0,85, fallback e reprocessamento | `test/unit/extraction.test.ts`, `test/integration/extraction.test.ts`, `test/unit/headless-extract.test.ts` (dentro de `npm test`) |
| Assinatura: cadastro, dupla confirmação, cancelamento, resumo e contrato cliente e servidor | `test/integration/subscriptions.test.ts`, `test/integration/web-assinatura-contract.test.ts`, `e2e/assinatura.spec.ts` |
| Envio real desligado por padrão em todos os ambientes (`SENDING_ENABLED=false`) | `test/infra/subscriptions-infra.test.ts` (dentro de `npm test`) |
| Documentos sem pergunta pendurada, sem travessão, sem id de conta e coerentes com o código | `test/infra/docs.test.ts` (dentro de `npm test`) |

## Limites que não podem regredir

| Limite | Valor/linha de base | Como medir |
|---|---|---|
| Tamanho de `dist/web` | 533002 bytes (`app.<hash>.js` 505365), medido em 2026-12-28 depois de `npm run build`; subiu 776 bytes em relação a 532226 por causa do id do build, dos atalhos `app.js` e `styles.css` e do atributo `data-build`, justificado por K3 em `docs/ACCEPTANCE.md`. Antes: 532226 (`app.js` 504930, 109632 gzip). Antes desta rodada: 481381 (PR #1) e 483358 (depois do esquema de extração). Subiu 50845 bytes em relação ao PR #1. Justificativa: filtros novos (`web/filters.ts`), bloco de cinco campos (`web/campos.ts`), telas de assinatura (`web/assinatura.ts`, `web/assinatura-view.ts`), a página `privacidade.html` e o esquema zod compartilhado com os campos de extração e de assinatura; o limite passa a ser "não crescer" a partir deste valor | `npm run build && du -sb dist/web` |
| Testes unitários, de integração e de infraestrutura | 586 testes em 36 arquivos (eram 297 em 20 no PR #1) | `npm test` |
| Testes E2E em Chromium real | 137 passam e 2 são pulados de propósito (capturas de tela só no projeto iPhone); eram 57 no PR #1 | `npm run test:e2e` |
| Violações axe sérias ou críticas | 0 | `npm run test:e2e` |
| Erros de console e de rede nos E2E | 0, com método, URL e status registrados; respostas esperadas (429, 503, 404, 400 e 500 nos testes de erro) são declaradas por teste | `network-console.log` anexado a cada teste |
| Violações axe sérias ou críticas nas telas novas (filtros, cartão, assinar, confirmar, gerenciar, cancelar, privacidade) | 0 | `e2e/filtros-campos.spec.ts`, `e2e/assinatura.spec.ts` |
| Envio real | Desligado: `SENDING_ENABLED=false` em todos os ambientes, e `SUBSCRIPTION_MODE=sandbox` recusado em produção | `test/infra/subscriptions-infra.test.ts` |
| Contato em log | 0 ocorrências (teste vermelho quando vaza) | `test/integration/subscriptions.test.ts` |
| Confiança mínima para confirmar um campo extraído | 0,85, com trecho-fonte conferido no texto | `test/unit/extraction.test.ts` |
| Itens por resumo | No máximo 20 mais a linha "+N no site" | `test/integration/subscriptions.test.ts` |
| Recursos proibidos nos templates | 0 | `npm run check:iac-rules` |
| Alvos de toque e texto no iPhone | alvos de pelo menos 44 px, texto de pelo menos 16 px | `e2e/iphone.spec.ts` |
| Custo AWS alvo | cerca de US$ 0,70 a 1,40 por mês depois desta rodada (estimativa, `docs/COST.md`; eram 0,40 a 0,80); teto US$ 5 com alerta. Só e-mail cabe no teto até cerca de 900 assinantes; WhatsApp passa do teto e não aparece no AWS Budgets (orçamento de mensagens próprio, `docs/COST.md`) | AWS Budgets em produção e fatura do provedor de mensagens |
| Créditos Kiro da extração | Cerca de 690 por mês com Opus 5.5 (estimativa, faixa 345 a 1380), fora da conta AWS | Linha `Credits` do primeiro run (`docs/RUNBOOK.md`, seção 14) |
| Buscas na web por execução | No máximo 5, uma chamada do modelo por edital; no máximo 3 tentativas por edital | `test/unit/search-scripts.test.ts` |
| Limiares da busca | Confiança de pelo menos 0,85 para confirmar; teto de 0,84 fora da allowlist e de 0,5 sem trecho achado | `test/unit/search-fields.test.ts` |
| Origem na interface | Exatamente 1 link "edital oficial" por card, axe sem violações, alvos de pelo menos 44 px, nenhum valor do exemplo do dono fora de `test/` e `e2e/` | `e2e/busca-origem.spec.ts`, `test/unit/owner-example-guard.test.ts` |
| Recência | dia 30 entra, dia 31 sai | `test/unit/recency.test.ts` |
| Aviso de dado velho | acima de 12 horas (exatamente 12 horas não é velho) | `test/unit/format.test.ts` e E2E |

Mudança que piora um limite só entra com justificativa explícita e aprovação do dono. Checagem bloqueante em PR não é contornada com flag sem registrar o motivo no próprio PR.

## Onde cada checagem roda

| Checagem | Sessão do agente | CI | PR |
|---|---|---|---|
| `npm run lint` e `typecheck` | sim | sim (`ci.yml`) | bloqueia |
| `npm test` | sim | sim | bloqueia |
| `npm run test:e2e` | sim | sim (instala Chromium) | bloqueia |
| `npm run synth` e `check:iac-rules` | sim | sim | bloqueia |
| `npm run scan:secrets` | sim | sim | bloqueia |
| `npm run test:preview` (inclui cabeçalhos de cache e versão publicada) | sim, contra a URL publicada | sim, após o deploy do preview (`preview-deploy.yml`, com `EXPECTED_BUILD` igual ao `BUILD_ID` do build) | bloqueia |
| Checagens de extração, assinatura, envio desligado e documentos | sim (dentro de `npm test`) | sim | bloqueia |
| Execução real da extração e envio real | não, nunca sem aprovação do dono | não | não bloqueia; depende do dono (`docs/RUNBOOK.md`) |
| Coleta headless agendada (`collect-headless.yml`, cron a cada 6 horas) | não | sim, só na `main`, precisa de `KIRO_API_KEY` | não bloqueia; o alarme `NoSuccessIn13h` mede a publicação |
| Busca na web (`web_search` só, sem credenciais AWS, `env -i`), contrato de origem e guarda do exemplo do dono | sim (`kiro-cli` falso, dentro de `npm test` e `npm run test:e2e`) | sim; a execução real só na `main` | bloqueia (os testes); a execução real não |
| Revisão de PR com Kiro headless | não | sim, precisa de `KIRO_API_KEY` | achados tratados antes do merge |
| Deploy de produção | não | não | manual pelo dono |

Nenhum job tem `continue-on-error` (verificado em `test/infra/workflows.test.ts`).

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| O tamanho do `app.js` (493 KB bruto) é a linha de base atual, não uma meta | O limite é "não crescer"; otimizar é trabalho separado com medição antes e depois |
| Safari real do iOS fora do alcance dos testes automáticos | Chromium com viewport e user agent de iPhone; checagem manual em iPhone real fica registrada como não testada em `docs/ACCEPTANCE.md` |
| Custo do Kiro depende do plano do dono | `docs/COST.md` separa a conta AWS dos créditos Kiro e declara a faixa como estimativa |
| A extração real, o envio real e o preview desta rodada não foram exercitados nesta sessão | As linhas correspondentes de `docs/ACCEPTANCE.md` ficam "não testado" ou "parcial" com o motivo; a execução real depende de credenciais do dono e é bloqueante só depois que ele as cadastrar |
| O custo de mensageria do WhatsApp não é vigiado pelo AWS Budgets | `docs/COST.md` propõe orçamento mensal de mensagens com alarme antes de ligar o canal; o envio real continua desligado |
| Os limites de contagem de testes só sobem | Remover teste exige justificativa no PR; a contagem é remedida a cada rodada |
