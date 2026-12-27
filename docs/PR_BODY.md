## Resumo

Primeira versão do concursos-radar: página estática com editais de concursos públicos recentes (30 dias), filtro por carreira, atualização a cada 6 horas por um pipeline serverless, coleta principal por Kiro headless com busca na web, infraestrutura em CDK, CI, preview e documentação.

Correções desta rodada, achadas no deploy real do preview:

- Concorrência reservada da Lambda desligada por padrão (a conta real tem cota 10 e rejeitou `ReservedConcurrentExecutions=1`). Entrou um lock condicional no DynamoDB com TTL: adquire no início, libera em `finally`, e uma execução que encontra o lock em uso sai limpa com um log.
- Smoke do preview: a asserção de que a página requisita `/favicon.svg` era falha do teste (o Chromium headless não busca o favicon no carregamento). Agora o teste confere o `link rel=icon` e o `apple-touch-icon` no HTML e pede os arquivos explicitamente.
- Classificação headless: o prompt de coleta agora pede `carreiraId` por cargo, da lista fechada, e o ingest revalida (regras primeiro, id inválido vira `outras`).

## Links

- Run da CI: pendente, preencher após push
- URL do preview: https://defla2kt876fq.cloudfront.net (dados de amostra, `meta.sample=true`). Se o PR trouxer outra URL, preencher: pendente, preencher após push
- Comentário da revisão com Kiro headless: pendente, preencher após push

## Feature para teste de integração

| Feature | Teste de integração |
|---|---|
| Pipeline: falha parcial, retry, falha total, dedupe, publicação atômica | `test/integration/pipeline.test.ts` |
| Lock contra execuções sobrepostas | `test/integration/pipeline.test.ts` grupo "pipeline lock", `test/unit/pipeline-parts.test.ts` (adaptador DynamoDB), `test/infra/infra.test.ts` |
| Headless: script, fallback, saída hostil, allowlist | `test/integration/headless.test.ts` |
| Classificação por `carreiraId` do modelo | `test/integration/headless.test.ts` ("collect carreiraId...") |
| Contrato cliente e servidor | `test/unit/web-data.test.ts` |
| Página: lista, filtros, estados, iPhone, acessibilidade | `e2e/app.spec.ts`, `e2e/iphone.spec.ts` (Chromium real) |
| Infraestrutura e regra estática de IaC | `test/infra/infra.test.ts`, `npm run check:iac-rules` |
| Workflows | `test/infra/workflows.test.ts` |
| Preview publicado | `e2e-preview/smoke.spec.ts` (Chromium real contra o CloudFront) |

## Aceite

[docs/ACCEPTANCE.md](docs/ACCEPTANCE.md): cada trecho do dono tem um check e um status. Itens "não testado": execução real do Kiro headless, Safari real do iOS, VoiceOver, run da CI, execução agendada real, dados reais em produção, revisão de PR com Kiro.

## Evidência vermelho e verde

| Mudança | Vermelho (sem a correção) | Verde (com a correção) |
|---|---|---|
| Sem reserva de concorrência por padrão | `test/infra/infra.test.ts`: 2 testes falharam com `site-stack.ts` revertido | 42 testes de infra passam |
| `carreiraId` do modelo | `test/integration/headless.test.ts`: 1 falha com `src/collectors/headless.ts` revertido | 18 testes passam |
| Regra estática de IaC | `node scripts/check-iac-rules.mjs test/fixtures/iac/forbidden.template.json` sai com 1 e lista cada tipo proibido | `npm run check:iac-rules`: 3 templates passaram |
| Smoke do preview | O teste antigo falhava na asserção de `/favicon.svg` na URL pública | `npm run test:preview`: 4 passaram |

## Verificações finais desta sessão

Rodadas em 2026-12-27 na branch `feat/mvp` (saídas completas nos findings de `.agents/tasks/task-concursos-radar-mvp/features/FEAT-005.json`):

| Comando | Resultado |
|---|---|
| `npm run lint` | sem avisos |
| `npm run typecheck` | sem erros |
| `npm test` | 19 arquivos, 269 testes passaram |
| `npm run test:e2e` | 51 passaram (Chromium real, desktop e iPhone) |
| `npm run synth` | stacks sintetizadas |
| `npm run check:iac-rules` | 3 templates passaram |
| `npm run scan:secrets` | arquivos limpos |
| `git grep` de 12 dígitos | nenhum resultado |
| `PREVIEW_URL=https://defla2kt876fq.cloudfront.net EXPECT_SAMPLE=true npm run test:preview` | 4 passaram |

Smoke do preview, requisições registradas: `GET https://defla2kt876fq.cloudfront.net/ 200`, `/styles.css 200`, `/app.js 200`, `/editais.json 200`, `/meta.json 200`, `/favicon.svg 200 image/svg+xml`, `/apple-touch-icon.png 200 image/png`. Nenhum erro de console ou de rede.

Capturas do preview: no desktop, título "Concursos abertos", linha "Atualizado em ... (horário de Brasília)", banner escuro "Dados de amostra, não são editais reais", barra de filtros à esquerda e cartões à direita com a contagem de dias; no iPhone, a mesma coluna única com o botão "Filtros" fixo na parte de baixo.

## Shift left: o que poderia ter pego isto antes

| Erro | O que poderia ter pego antes do dono | Check |
|---|---|---|
| Falha de cota com concorrência reservada (`ReservedConcurrentExecutions=1` rejeitado na conta real, cota 10) | Um teste de infraestrutura que impedisse reserva por padrão, e uma premissa do plano checada contra a cota da conta antes do deploy | Teste de infra (nível 2): sem reserva por padrão, reserva só com número positivo; mais o lock no DynamoDB com testes de integração. Vermelho: 2 falhas com a IaC antiga; verde: 42 passam |
| Asserção de favicon errada (esperava requisição do navegador que o Chromium headless não faz) | Rodar o smoke contra uma URL pública real antes de declarar o teste pronto, e escrever a asserção sobre o HTML declarado e o arquivo servido, não sobre um comportamento do navegador | Smoke corrigido (nível 2): confere `link rel=icon` e `apple-touch-icon` e pede os arquivos com status e content-type. Vermelho: falhou na URL pública; verde: 4 passaram |
| Prompt de coleta sem `carreiraId` (classificação do modelo não ligada ponta a ponta) | Um teste que lê o prompt e o ingest juntos | Teste de integração (nível 2) que lê o prompt e valida o ingest. Vermelho: 1 falha sem a correção; verde: 18 passam |

Steering só para o resíduo: nenhuma linha nova de steering foi necessária, porque os checks acima cobrem as classes de erro.

## Skills carregadas por agente

- Agente da interface (FEAT-003): `frontend-design`, `unslop`, `accessibility-engineering`, carregadas com `load_resource` antes de codar a interface.
- Agente de documentação e correções (FEAT-005): nenhuma skill de interface foi carregada, porque não houve mudança visual nesta rodada.

## Limitações conhecidas e mitigações

- Kiro headless real não comprovado (sem `kiro-cli` e sem chave): script e fallback testados com `kiro-cli` falso; o primeiro run manual com `KIRO_API_KEY` é o teste real; sem a chave a fonte fica ignorada e o último JSON permanece.
- Safari real do iOS não testado: Chromium com viewport e user agent de iPhone 13 cobre alvos de toque, fontes, rolagem e axe.
- DOU: robots.txt do in.gov.br proíbe tudo e o INLABS exige conta autorizada; coletor desligado por padrão, parser coberto só por teste de contrato.
- Preview serve dados de amostra: banner fixo e `meta.sample=true`.
- Merge sem publicação em produção: produção é manual e não foi executada. Estado atual: preview publicado, produção não publicada.
- Fila e orçamento da CI: pendente, preencher após push.
