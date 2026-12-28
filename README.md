# concursos-radar

Lista de editais de concursos públicos recentemente abertos, filtrável por carreira, atualizada a cada 6 horas. Serverless na AWS (S3, CloudFront, Lambda, DynamoDB, EventBridge Scheduler). A coleta principal usa Kiro headless com busca na web.

Documentos: [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md), [SECURITY.md](SECURITY.md), [CONSTRAINTS.md](CONSTRAINTS.md), [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md), [docs/RUNBOOK.md](docs/RUNBOOK.md), [docs/COST.md](docs/COST.md).

## Início rápido

Requer Node 22 ou superior.

```
npm ci
npx playwright install chromium     # uma vez, para o E2E
npm run lint && npm run typecheck
npm test                            # unitários, integração e infraestrutura
npm run test:e2e                    # Chromium real, desktop e viewport iPhone
npm run synth && npm run check:iac-rules && npm run scan:secrets
```

Ver a página localmente com dados de amostra: `npm run build -- --with-sample` e sirva `dist/web` com qualquer servidor estático.

Smoke do preview publicado: `PREVIEW_URL=<SiteUrl> npm run test:preview` (`EXPECT_DATA=auto|sample|real`, padrão `auto`: segue o `meta.json`).

## Estrutura

`src/core` (regras puras), `src/collectors`, `src/pipeline` (Lambda), `web/` (site estático), `infra/` (CDK), `taxonomy/`, `prompts/`, `scripts/`, `test/`, `e2e/`, `e2e-preview/`, `docs/`.

Deploy de preview e de produção: ver o runbook. Produção é manual.
