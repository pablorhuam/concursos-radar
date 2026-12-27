# SECURITY.md

> Decisões aprovadas pelo dono em 2026-12-27.

## Autenticação e autorização

A página é pública e somente leitura (D8). Não há login nem escrita pelo público. O bucket S3 bloqueia todo acesso público e só o CloudFront lê, por OAC, e só os arquivos da página mais `editais.json` e `meta.json`: uma negação explícita na política do bucket (`NotResource`) cobre `inbox/`, `versions/` e qualquer outro prefixo (teste em `test/infra/infra.test.ts`). A Lambda do pipeline lê, grava e apaga apenas as chaves que usa (`editais.json`, `meta.json`, `versions/*`, `inbox/*`), sem ação com curinga.

O deploy de preview usa OIDC do GitHub com a role `concursos-radar-github-preview-deploy`. A confiança vale só para branches `feat/*` e pull requests deste repositório; PRs de fork não recebem token OIDC e o workflow também os ignora. A coleta usa a role `concursos-radar-github-collect`, confiável só para `main`, que só grava em `inbox/` do bucket de produção e invoca a Lambda de produção. O provedor OIDC da conta é reutilizado, não recriado.

Nenhuma política direta usa `Resource *` ou ação de administrador (teste em `test/infra/infra.test.ts`). Isso não significa que não exista caminho até administrador: ver o risco residual do bootstrap do CDK em "Limitações conhecidas e mitigações".

## Segredos e dados sensíveis

Somente nomes, nunca valores.

| Nome | Onde | Uso |
|---|---|---|
| `KIRO_API_KEY` | Secret do GitHub Actions | Autenticar o `kiro-cli` headless e a revisão de PR |
| `AWS_PREVIEW_ROLE_ARN` | Variável do GitHub Actions | Role do deploy de preview |
| `AWS_COLLECT_ROLE_ARN` | Variável do GitHub Actions | Role da coleta |
| `/concursos-radar/prod/github-dispatch-token` | Parâmetro SSM SecureString | Token fino de dispatch lido pela Lambda; a IaC nunca cria nem guarda o valor |

O repositório não contém id de conta, ARN com conta ou token. `npm run scan:secrets` e a checagem de números de 12 dígitos rodam na CI e na sessão.

## Superfícies externas

| Superfície | Controle |
|---|---|
| Workflow de coleta headless | Ordem fixa: instala o Kiro, roda a coleta SEM credenciais AWS e com ambiente mínimo (`env -i`, só `PATH`, `HOME` e a chave do Kiro, sem variáveis do OIDC), e só depois configura a role OIDC para enviar ao inbox e invocar a Lambda. O passo de invoke falha em erro da função ou em lock (`scripts/check-ingest-result.mjs`) |
| Instalador do Kiro CLI | Versão fixa e checksum do script de instalação conferido antes de executar; nenhum `curl` direto para o shell. A atualização é um commit que muda a versão e o checksum (ver `docs/RUNBOOK.md`) |
| Ações do GitHub | Fixadas por SHA de commit, com a tag em comentário |
| Revisão de PR (`pr-review.yml`) | Permissão somente leitura por padrão; o job que roda o modelo não tem token de escrita; outro job, sem a chave do Kiro, posta o comentário; PRs de fork são ignorados; a saída é filtrada por `scripts/redact-secrets.mjs` antes de virar comentário |
| Saída do Kiro headless (não confiável) | zod, allowlist de domínios, limites de tamanho e de itens, texto tratado como dado, `--trust-tools=web_search` apenas (nunca `--trust-all-tools`), chave só por variável de ambiente |
| Registros de fontes confiáveis | O item do headless nunca altera status, URL, título, prazo, cargos nem data de um registro vindo de fonte determinística; só preenche banca, município e vagas ausentes |
| Fontes do DOU | O robots.txt é respeitado antes de cada requisição; coletor desligado por padrão |
| Cabeçalhos do CloudFront | CSP `default-src 'self'`, HSTS, nosniff, referrer `no-referrer`, `frame-ancestors 'none'` |
| Links para editais | Só https em domínios da allowlist, `rel` seguro |
| Dispatch para o GitHub | Token por nome de parâmetro SSM, permissão de leitura só nesse nome |

## Regras para agentes

- Nunca commitar segredos.
- Perguntar ao dono antes de mudar autenticação, permissões ou produção.
- Sinalizar qualquer conflito com este documento em vez de contorná-lo.
- Produção só é implantada manualmente pelo dono (ver `docs/RUNBOOK.md`).

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| O token de dispatch é um segredo de longa duração | Token fino, limitado a este repositório e a Actions; rotação documentada no runbook |
| Revisão de PR e preview rodam só para PRs do mesmo repositório | PRs de fork não recebem segredos |
| Risco residual do bootstrap do CDK: a role de preview assume `deploy-role`, `file-publishing-role` e `lookup-role` do bootstrap. A `deploy-role` entrega qualquer template ao CloudFormation, que o executa com a role `cfn-exec` do bootstrap, administrador da conta no bootstrap padrão. Quem executa código numa branch `feat/*` ou num PR do mesmo repositório alcança administrador por esse caminho indireto | Mitigado, não eliminado: a confiança ficou restrita a `feat/*` e PR do mesmo repositório, a role de preview não assume `cfn-exec` nem curinga, e só colaboradores com escrita no repositório chegam a ela. Eliminar de vez exige re-bootstrap com política de execução reduzida (`--cloudformation-execution-policies`) ou ambiente de aprovação no GitHub, decisão do dono que não foi tomada nesta mudança |
| O modelo da revisão de PR precisa da chave do Kiro no ambiente do próprio processo, e a ferramenta `read_file` poderia lê-la | Ambiente mínimo (`env -i`), saída filtrada contra o valor da chave e contra padrões de token, comentário apenas consultivo, rotação da chave se houver suspeita |
| A coleta headless também precisa da chave do Kiro no ambiente do modelo | Sem credenciais AWS nem token OIDC nesse passo; a saída é tratada como dado não confiável |
| Itens da lista publicada vêm só do que o pipeline gravou; a página tolera um item inválido | A página ignora o item e mostra a contagem de ignorados; se todos forem inválidos, mostra erro |
| Sem varredura de dependências automatizada além do `npm audit` manual | Rotina de manutenção recomendada, um PR por vez |
