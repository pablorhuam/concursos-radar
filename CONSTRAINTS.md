# CONSTRAINTS.md

> Decisões aprovadas pelo dono em 2026-12-27. Linha de base medida em 2026-12-27.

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
| Smoke do preview publicado | `PREVIEW_URL=<SiteUrl> npm run test:preview` |

## Limites que não podem regredir

| Limite | Valor/linha de base | Como medir |
|---|---|---|
| Tamanho de `dist/web` | 483358 bytes (`app.js` 470288, 98797 gzip). Subiu 1977 bytes (+599 gzip) em relação a 481381: o esquema zod compartilhado ganhou os campos opcionais de extração que a página precisa ler | `npm run build && du -sb dist/web` |
| Testes unitários, de integração e de infraestrutura | 373 testes em 24 arquivos | `npm test` |
| Testes E2E | 57 (desktop e iPhone) | `npm run test:e2e` |
| Violações axe sérias ou críticas | 0 | `npm run test:e2e` |
| Erros de console e de rede nos E2E | 0, com URL e status registrados | `network-console.log` anexado a cada teste |
| Recursos proibidos nos templates | 0 | `npm run check:iac-rules` |
| Alvos de toque e texto no iPhone | alvos de pelo menos 44 px, texto de pelo menos 16 px | `e2e/iphone.spec.ts` |
| Custo AWS alvo | cerca de US$ 0,40 a 0,80 por mês (estimativa, `docs/COST.md`); teto US$ 5 com alerta | AWS Budgets em produção |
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
| `npm run test:preview` | sim, contra a URL publicada | sim, após o deploy do preview (`preview-deploy.yml`) | bloqueia |
| Revisão de PR com Kiro headless | não | sim, precisa de `KIRO_API_KEY` | achados tratados antes do merge |
| Deploy de produção | não | não | manual pelo dono |

Nenhum job tem `continue-on-error` (verificado em `test/infra/workflows.test.ts`).

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| O tamanho do `app.js` (468 KB bruto) é a linha de base atual, não uma meta | O limite é "não crescer"; otimizar é trabalho separado com medição antes e depois |
| Safari real do iOS fora do alcance dos testes automáticos | Chromium com viewport e user agent de iPhone; checagem manual em iPhone real fica registrada como não testada em `docs/ACCEPTANCE.md` |
| Custo do Kiro depende do plano do dono | `docs/COST.md` separa a conta AWS dos créditos Kiro e declara a faixa como estimativa |
