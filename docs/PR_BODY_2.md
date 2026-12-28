# PR 2 (empilhado): assinaturas, filtros e extração de campos do edital

- Base do PR: `feat/mvp` (não `main`). Branch: `feat/assinaturas-extracao`.
- Não mergear sem avaliação do dono.

## Por que um PR empilhado e não uma atualização do PR #1

O PR #1 (`feat/mvp`) continua revisável e mergeável sozinho: ele entrega a lista, o filtro por carreira, o pipeline e o preview, e já tem CI e preview verificados. Este PR acrescenta só o delta (filtros novos, campos do edital, extração, assinaturas), então a revisão dele tem um diff limitado e uma regressão aqui não contamina o PR #1. Misturar tudo no PR #1 forçaria o dono a revisar de uma vez uma mudança que cresce o bundle em cerca de 10 por cento, cria uma API pública de escrita e muda o workflow de coleta. A CI roda em `pull_request` para qualquer base, então o PR empilhado recebe os mesmos jobs. Ao mergear o PR #1, o GitHub reaponta a base deste PR para `main`.

## Resumo

- **Filtros** por cargo, nível, escolaridade, cidade, estado e órgão, combináveis com carreira e esfera, com estado na URL e contagens.
- **Cinco campos por edital** (inscrições, data da prova, taxa, período de isenção, remuneração) no cartão, com "Não extraído" e "Não confirmado" quando não há certeza.
- **Extração por IA** com Kiro headless (`claude-opus-5.5`, reserva `claude-sonnet-5.5`): download determinístico do edital (allowlist, `robots.txt`, limites), modelo sem ferramentas, validação por campo, limiar de 0,85, trecho-fonte conferido, reprocessamento.
- **Assinatura por e-mail ou WhatsApp**: dupla confirmação, três frequências, filtros herdados, gestão, cancelamento com um toque, resumo agendado. Envio real desligado por padrão; o preview roda em modo de teste com caixa de saída falsa e aviso na tela.
- **Documentação**: `PRODUCT.md` (D10 a D19), `DESIGN.md`, `SECURITY.md`, `CONSTRAINTS.md`, `docs/ACCEPTANCE.md`, `docs/COST.md`, `docs/LGPD.md`, `docs/RUNBOOK.md`.

## Links (o orquestrador preenche)

- PR: pendente, preencher após push
- Run verde da CI (workflow `CI`, commit): pendente, preencher após push
- URL do preview, atualizada e testada: pendente, preencher após push
- Run do smoke do preview (`e2e-preview/smoke.spec.ts`): pendente, preencher após push
- Comentário da revisão com Kiro headless: pendente, preencher após push

## Aceite

[docs/ACCEPTANCE.md](ACCEPTANCE.md), seção "Assinaturas, filtros e extração": uma linha por detalhe do pedido do dono, com o trecho exato, o check, o status (passou, parcial, não testado) e a evidência. As linhas do preview e da CI ficam "não testado" até a etapa de publicação rodar.

## Feature para teste de integração

| Feature | Teste de integração |
|---|---|
| Filtros novos e campos do edital | `e2e/filtros-campos.spec.ts` (Chromium real), `test/unit/web-filters.test.ts`, `test/unit/web-campos.test.ts` |
| Assinar, confirmar, gerenciar, receber e cancelar | `e2e/assinatura.spec.ts` (Chromium real, servidor com o `handleApi` real), `test/integration/subscriptions.test.ts` |
| Contrato cliente e servidor da assinatura | `test/integration/web-assinatura-contract.test.ts` (cliente da página contra o handler real, com e sem modo de teste) |
| Resumo agendado e idempotência | `test/integration/subscriptions.test.ts` (grupo do resumo) |
| Extração: download, modelo, validação, fallback, reprocessamento | `test/unit/fetch-edital-text.test.ts`, `test/unit/headless-extract.test.ts`, `test/unit/extraction.test.ts`, `test/integration/extraction.test.ts` |
| Dados antigos (sem campos novos) | `test/integration/extraction.test.ts` (edital antigo reingerido) e `e2e/filtros-campos.spec.ts` ("old data without any extraction field...") |
| Infraestrutura nova | `test/infra/subscriptions-infra.test.ts`, `test/infra/infra.test.ts`, `npm run check:iac-rules` |
| Documentos | `test/infra/docs.test.ts`, `test/infra/runbook.test.ts` |
| Preview publicado | `e2e-preview/smoke.spec.ts` (escrito, a executar contra o preview) |

## Infraestrutura nova (sem ids de conta)

- Tabela DynamoDB `concursos-radar-<stage>-subscribers` (sob demanda, TTL, sem PITR, RETAIN em produção, DESTROY no preview).
- Lambdas `concursos-radar-<stage>-api` (Function URL com cabeçalho de verificação de origem, atrás do CloudFront em `/api/*`) e `concursos-radar-<stage>-digest`.
- Schedule `concursos-radar-<stage>-subscriptions-digest` (minuto 30 de cada seis horas) com DLQ existente e retry.
- Dois alarmes de erro de Lambda; comportamento `api/*` e política de origem no CloudFront.
- Parâmetro SSM `site-url` criado pela stack; `subscriptions-pepper` e `whatsapp-token` são do dono (só nomes).
- Dependência nova: `@aws-sdk/client-sesv2`, usada só pelo remetente de e-mail, desligado por padrão.

## O que pode regredir em relação ao comportamento atual (PR #1)

| Área | Antes | Agora | Como está coberto |
|---|---|---|---|
| Tamanho de `dist/web` | 481381 bytes | 532226 bytes (mais a página `privacidade.html`, o código de filtros, campos e assinatura) | `CONSTRAINTS.md` registra a nova linha de base com justificativa; o dono aprova o aumento |
| Formato de `editais.json` | Itens sem extração | Campos opcionais `extracao`, `extracaoStatus`, `extracaoTentativas`, `extracaoMotivo` | Formato antigo ainda é lido e republicado igual (teste de contrato e de ingestão com edital antigo) |
| Cartão do edital | Prazo no cartão | Bloco novo de cinco campos; o prazo de inscrição aparece duas vezes (faixa e bloco) | `e2e/filtros-campos.spec.ts`; ajuste visual possível |
| Barra de filtros no iPhone | Folha com carreira, UF e esfera | Mais controles (cargo, nível, escolaridade, cidade, órgão) e botão de assinatura | `e2e/iphone.spec.ts`: alvos de 44 px e texto de 16 px; Safari real: não testado |
| Distribuição CloudFront | Só a origem do S3 | Nova origem e comportamento `api/*` | Teste de template; comportamento real no AWS: não testado até o preview rodar |
| Páginas de erro do CloudFront | 403 e 404 viram `index.html` | Igual; a API usa 400 para resultados normais e a página nunca lê 403, 404 ou 405 como JSON | `e2e/assinatura.spec.ts` ("404 de /api/*...") |
| Workflow de coleta | Coleta e ingest, 30 minutos | Mais download e extração, 75 minutos, novas variáveis opcionais | `test/infra/workflows.test.ts`; execução real: não testado |
| Ingest | Só candidatos | Também arquivos de extração; extração sozinha não publica quando a coleta falhou | `test/integration/extraction.test.ts` |
| Custo da conta AWS | Cerca de US$ 0,40 a 0,80 por mês | Mais cerca de US$ 0,30 a 0,60 (estimativa) | `docs/COST.md` |
| Roles IAM | Role do pipeline | Duas roles novas; a role do pipeline não ganha acesso à tabela de assinantes | `test/infra/subscriptions-infra.test.ts` |
| Lint | Globais padrão | `eslint.config.js` com `Buffer`, `URL`, `fetch` e `AbortSignal` para `.mjs` | `npm run lint` |

Divergência entre produção e repositório: produção nunca foi implantada, então não há estado de produção para reconciliar. O preview (stack única) será atualizado por este PR.

## Dependências do dono

- Decidir sobre o envio real (nada é enviado sem aprovação): identidade SES, conta e modelos do WhatsApp, parâmetros SSM, orçamento de mensagens (`docs/RUNBOOK.md`, seção 11; `docs/COST.md`, o WhatsApp passa do teto de US$ 5).
- Informar `PRIVACY_CONTACT_EMAIL` e confirmar a decisão D19 (controlador e contato).
- Cadastrar `KIRO_API_KEY` e as variáveis `SITE_URL`, `KIRO_EXTRACT_MODEL`, `KIRO_EXTRACT_FALLBACK_MODEL`; confirmar na primeira execução real que os ids de modelo 5.5 são aceitos (confirmado no run #2 para `claude-opus-5.5`).
- Aprovar o aumento do bundle e as decisões D10 a D19.

## Verificação feita

Rodado localmente em 2026-12-28, no commit desta etapa (antes do push):

| Comando | Resultado |
|---|---|
| `npm run lint` | passou |
| `npm run typecheck` | passou |
| `npm test` | 586 testes em 36 arquivos, todos passaram |
| `npm run test:e2e` | 137 passaram e 2 pulados, Chromium real (desktop e iPhone 13) |
| `npm run synth` | passou (preview, prod e github) |
| `npm run check:iac-rules` | 3 templates passaram |
| `npm run scan:secrets` | 153 arquivos limpos |
| `npm run build` e `du -sb dist/web` | 532226 bytes (`app.js` 504930, 109632 gzip) |

Vermelho e verde dos checks novos: o teste de rastreabilidade do aceite (`test/infra/docs.test.ts`) tem um caso vermelho (citação parafraseada é recusada) e um verde (citação literal passa); a primeira execução dele ficou vermelha enquanto os marcadores de contagem não estavam preenchidos e ficou verde depois. Run da CI: pendente (link acima). Preview, verificado à mão contra a URL pública em 2026-12-28 depois do `cdk deploy concursos-radar-preview` (o `cdk diff` não substituiu nem apagou tabela, bucket ou distribuição): `npm run test:preview` com `EXPECT_SAMPLE=true` passou em 8 testes; roteiro avulso em Chromium real cobriu filtros combinados com URL mantida após recarregar, os cinco campos com "Não extraído", assinatura por e-mail e por WhatsApp até o cancelamento, favicon e apple-touch-icon com 200, zero erros de console e de rede. As Lambdas rodam com `SENDING_ENABLED=false` e `SUBSCRIPTION_MODE=sandbox`, e os contatos fictícios aparecem 0 vezes nos logs. Esse resultado vale para o commit implantado, não para o run da CI do PR. Os "passou" de `docs/ACCEPTANCE.md` valem só para os checks locais citados em cada linha.

## Não verificado

Extração com modelo real e editais reais; ids de modelo 5.5 no Kiro real; `pdftotext` real; CloudFront para a Function URL e DynamoDB reais; envio real por SES e WhatsApp (proibido sem aprovação); Safari real do iOS e VoiceOver; CI e preview (preenchidos pelo orquestrador); revisão por advogado do texto de LGPD.
