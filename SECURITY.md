# SECURITY.md

> Decisões aprovadas pelo dono em 2026-12-27.

## Autenticação e autorização

A página é pública e somente leitura (D8). Não há login nem escrita pelo público. O bucket S3 bloqueia todo acesso público e só o CloudFront lê, por OAC. O deploy de preview usa OIDC do GitHub com a role `concursos-radar-github-preview-deploy` (confiança limitada a este repositório, em branches e pull requests). A coleta usa a role `concursos-radar-github-collect`, confiável só para `main`, que só grava em `inbox/` do bucket de produção e invoca a Lambda de produção. Nenhuma política usa `Resource *` ou ação de administrador (teste em `test/infra/infra.test.ts`). O provedor OIDC da conta é reutilizado, não recriado.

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
| Saída do Kiro headless (não confiável) | zod, allowlist de domínios, limites de tamanho e de itens, texto tratado como dado, `--trust-tools=web_search` apenas (nunca `--trust-all-tools`), chave só por variável de ambiente |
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
| Sem varredura de dependências automatizada além do `npm audit` manual | Rotina de manutenção recomendada, um PR por vez |
