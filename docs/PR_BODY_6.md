# PR 6 (empilhado): busca na web para campos que o edital não preencheu

- Base do PR: `fix/oidc-immutable-sub` (não `main`). Branch: `feat/busca-campos-faltantes`.
- Não mergear sem avaliação do dono.

## Por que um PR empilhado

Esta branch parte dos commits que já corrigem o que a coleta real mostrou: o smoke do preview com `EXPECT_DATA=auto` (segue o `meta.json` em vez de exigir amostra para sempre), a remoção do status `amostra` depois de dados reais e o teste do parser do AWS CLI com timeout declarado. Misturar a busca nessas correções esconderia o delta. Empilhar mantém o diff deste PR limitado à busca e deixa o PR de base revisável e mergeável sozinho. Ao mergear a base, o GitHub reaponta este PR para `main`.

## Resumo

- **Busca**: quando o edital não preenche um campo, até 5 editais por execução e 3 tentativas por edital vão ao Kiro headless com só a ferramenta `web_search`, antes das credenciais AWS, com `env -i`. O texto da fonte é baixado por script determinístico (https público, SSRF recusado, `robots.txt`).
- **Dados**: `origem` ("edital" ou "busca") e `fonteUrl` por campo, `buscaTentativas` e `buscaEm` no edital. O `editais.json` antigo continua válido.
- **Precedência**: o edital vence a busca. Campo sem fonte https ou sem trecho continua "Não extraído".
- **Interface**: campo vindo da busca mostra "Via busca na web", "Fonte: domínio" (link com só o host) e "confira no edital". Continua exatamente um link "edital oficial" por card.
- **Exemplo do dono**: nunca é dado fixo. Uma guarda de teste falha se os valores aparecerem fora de `test/`, `e2e/` e `.agents/`.
- **Documentos**: `PRODUCT.md` (D20), `DESIGN.md`, `SECURITY.md`, `CONSTRAINTS.md`, `docs/COST.md`, `docs/RUNBOOK.md` (seção 15), `docs/ACCEPTANCE.md` (linhas Z1 a Z13, no texto exato do dono).

## Links (o orquestrador preenche)

- PR: pendente, preencher após push
- Run verde da CI (workflow `CI`, commit): pendente, preencher após push
- URL do preview, atualizada e testada: pendente, preencher após push
- Run do smoke do preview: pendente, preencher após push
- Comentário da revisão com Kiro headless: pendente, preencher após push

## Funcionalidade para teste de integração

| Funcionalidade | Teste de integração |
|---|---|
| Preencher campo faltante via busca com origem, confiança e fonte | `test/integration/search-fields.test.ts` (a), ingestão com portas falsas |
| Campo sem fonte, sem trecho ou com URL inválida continua não extraído | `test/integration/search-fields.test.ts` (b) |
| Edital tem precedência sobre a busca (nos dois sentidos) | `test/integration/search-fields.test.ts` (c) |
| Injeção na saída da busca não muda id, url, status nem outros editais | `test/integration/search-fields.test.ts` |
| Passos de busca antes das credenciais, só `web_search`, `env -i`, comandos aceitos pelo parser real do AWS CLI | `test/infra/workflows.test.ts`, `test/infra/workflow-aws-cli.test.ts` |
| Contrato do formato antigo (sem `origem`) | `test/unit/search-fields.test.ts`, `test/unit/web-campos.test.ts` (dados antigos) |
| Exemplo do dono nunca vira dado fixo | `test/unit/owner-example-guard.test.ts` |
| Origem busca vs edital no card, fonte, "Não confirmado", "Não extraído", 1 link por card, axe, alvos de 44 px | `e2e/busca-origem.spec.ts` (Chromium real, desktop e iPhone 13) |
| Documentos e linhas de aceite no texto do dono | `test/infra/docs.test.ts`, `test/infra/runbook.test.ts` |

## Red e green

- Interface, unitário: `test/unit/web-campos.test.ts`, 3 falhas antes (origem, fonte e intervalo misto); 23 de 23 depois.
- Interface, navegador: `e2e/busca-origem.spec.ts` no projeto desktop, 4 falhas antes (origem, "Não confirmado", campos do edital sem marca, link único); 16 de 16 depois (desktop e iPhone).
- Documentos: `test/infra/docs.test.ts` falhou para `docs/PR_BODY_6.md` ausente (2 falhas) e passou com este arquivo.
- Busca e ingestão (commits anteriores da branch): 9 falhas antes, `npm test` verde depois; guarda do exemplo do dono vermelha com valor plantado em `src/`.
- Verde final desta sessão: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e` (169 passaram, 2 pulados de propósito), `npm run synth`, `npm run check:iac-rules`, `npm run scan:secrets`.

## O que pode regredir

- Cards com dados antigos: sem `origem` renderizam como antes (teste de contrato com `editais-current-format.json`).
- Um valor de busca faz o card pedir conferência (`precisaConferir`), então o link do edital fica destacado em mais cards.
- `extracaoStatus` não muda com a busca, para a extração do edital continuar sendo tentada.
- O bundle cresce um pouco (`web/campos.ts`, `web/app.ts`, `web/styles.css`); o limite de `dist/web` está em `CONSTRAINTS.md`.

## Endurecimento após a revisão 1 e a refutação

Corrigidos, cada um com teste vermelho antes (`.agents/tasks/task-busca-campos-faltantes/red-green.md`): C1 legado vence busca, C2 valor dentro do trecho, página do mesmo concurso, C3 filtro de endereço em bytes, checagem no `lookup` da conexão (`node:https`, portável, sem dependência nova), e seleção que volta a buscar campo de busca `nao_confirmado`.

Não corrigidos, com justificativa:
- Item 6 (link `nao_confirmado` para fonte fora da allowlist): o dono exigiu mostrar valores `nao_confirmado` com o link da fonte. O link mostra só o host, é só https e usa `rel="noopener noreferrer"`; o card sempre pede conferência.
- C5 parcial (teto de 20 arquivos na ingestão): cada edital tem no máximo 3 tentativas e a seleção entrega no máximo 5 por execução, então o teto de 20 não é alcançável pelo fluxo normal; ele só protege contra lixo no bucket.

## Endurecimento após a revisão 2 (itens 1 a 6)

Cada item com teste vermelho antes e verde depois (`test/unit/search-hardening-v2.test.ts`, linhas Z21 a Z26 em `docs/ACCEPTANCE.md`; evidência em `.agents/tasks/task-busca-campos-faltantes/red-green.md`):
1. `htmlToText` corta o HTML em 2 milhões de caracteres e remove script, style e comentários em passada linear (antes 7,7 s com 640 KB de `<script>` sem fechar; agora abaixo de 1 s).
2. Dinheiro só confirma com `R$` ou `reais` ao lado do número ("Lei 70 de 2020" e "3.000 candidatos" não confirmam mais). Correção posterior: o segundo número de uma faixa só vale com o mesmo formato monetário do primeiro (",dd") ou seguido de "reais", e nunca seguido de outra palavra; "R$ 700,00 e 70 vagas", "R$ 320 e 2 vagas" e "R$ 1.500,00 a 10 dias" deixaram de confirmar 70, 2 e 10.
3. Identidade da página: órgão em palavras inteiras (SES não casa em "sessões") e, havendo número de edital, o número com ano (09/2026 não casa 01/2026); senão `nao_confirmado`.
4. `robots.txt` é lido em fluxo com teto de 500 KB.
5. Caminho de sucesso do `pinnedFetch` testado por transporte injetável contra servidor local (200, cabeçalhos, redirecionamento revalidado, teto de 15 MB). Não testado: TLS real com certificado autoassinado (sem `openssl` no ambiente, sem chave no repositório).
6. Datas `dd.mm.yyyy` e "7 e 8 de junho de 2026" passam a confirmar (trivial). Ano de dois dígitos segue `nao_confirmado`, por escolha.

Verificação local: lint, typecheck, `npm test` (45 arquivos, 761 passaram, 1 ignorado), `npm run test:e2e` (169 passaram, 2 ignorados), synth, `check:iac-rules` (3 templates), `scan:secrets` (176 arquivos limpos). CI no GitHub e preview: dependem do push do orquestrador.

## Não testado

- Execução real do `kiro-cli` com `web_search` e downloads reais da web: só depois do merge na `main` (a role de coleta só confia na `main`) e com `KIRO_API_KEY`.
- Ingestão real no S3 e na Lambda.
- Custo real da busca: `docs/COST.md` é estimativa.
- CI no GitHub, preview atualizado e testado, revisão do PR com Kiro headless: dependem do push do orquestrador (FEAT-004).
- Safari real do iOS (a verificação usa Chromium com viewport e user agent de iPhone 13).
- A variável `KIRO_SEARCH_MAX` citada no plano não existe: o limite está em `scripts/select-search-targets.mjs`.

## Shift left: o que poderia ter pego isto antes

Resposta, o que poderia ter pego isto antes: o rótulo errado de origem e a publicação do exemplo do dono como dado. Os dois têm check executável: o contrato de `origem` no schema zod e nos testes de `web/campos.ts`, e a guarda `test/unit/owner-example-guard.test.ts` (nível 2, teste em CI). Steering só ficou para o julgamento de design. O dono não foi o primeiro detector nesta rodada.

## Skills carregadas (UI)

`frontend-design`, `unslop` e `accessibility-engineering`, pelo coder da FEAT-003, antes de alterar a interface.
