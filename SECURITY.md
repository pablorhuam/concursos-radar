# SECURITY.md

> Decisões aprovadas pelo dono em 2026-12-27.
>
> Superfícies de assinatura e extração: decididas em 2026-12-28 pelo agente a partir do pedido do dono; o dono confirma na revisão do PR.

## Autenticação e autorização

A lista é pública e somente leitura (D8). Não há login. A escrita pelo público é só a assinatura em `/api/*` (cadastro, confirmação, gestão, cancelamento), sem conta: quem tem o link com a chave aleatória da mensagem gerencia aquela assinatura, e ninguém mais. O bucket S3 bloqueia todo acesso público e só o CloudFront lê, por OAC, e só os arquivos da página mais `editais.json` e `meta.json`: uma negação explícita na política do bucket (`NotResource`) cobre `inbox/`, `versions/` e qualquer outro prefixo (teste em `test/infra/infra.test.ts`). A Lambda do pipeline lê, grava e apaga apenas as chaves que usa (`editais.json`, `meta.json`, `versions/*`, `inbox/*`), sem ação com curinga.

O deploy de preview usa OIDC do GitHub com a role `concursos-radar-github-preview-deploy`. A confiança vale só para branches `feat/*` e pull requests deste repositório, no formato de subject imutável que o GitHub emite aqui (`repo:OWNER@OWNER-ID/REPO@REPO-ID:...`, ver `docs/RUNBOOK.md`; o formato legado não é aceito); PRs de fork não recebem token OIDC e o workflow também os ignora. A coleta usa a role `concursos-radar-github-collect`, confiável só para `main` por `StringEquals` exato em `sub` e `aud`, sem curingas (cobre `workflow_dispatch` e `schedule`, ambos em `main`), que só grava em `inbox/` do bucket de produção e invoca a Lambda de produção. O provedor OIDC da conta é reutilizado, não recriado.

Nenhuma política direta usa `Resource *` ou ação de administrador (teste em `test/infra/infra.test.ts`). Isso não significa que não exista caminho até administrador: ver o risco residual do bootstrap do CDK em "Limitações conhecidas e mitigações".

## Segredos e dados sensíveis

Somente nomes, nunca valores.

| Nome | Onde | Uso |
|---|---|---|
| `KIRO_API_KEY` | Secret do GitHub Actions | Autenticar o `kiro-cli` headless e a revisão de PR |
| `AWS_PREVIEW_ROLE_ARN` | Variável do GitHub Actions | Role do deploy de preview |
| `AWS_COLLECT_ROLE_ARN` | Variável do GitHub Actions | Role da coleta |
| `COLLECT_BUCKET`, `COLLECT_FUNCTION` | Variáveis do GitHub Actions (não são segredos) | Alvo da coleta agendada; validados por regex antes de uso |
| `/concursos-radar/prod/github-dispatch-token` | Parâmetro SSM SecureString, opcional e desligado por padrão | Token fino de dispatch lido pela Lambda só com `headlessDispatch`; a IaC nunca cria nem guarda o valor |
| `/concursos-radar/prod/subscriptions-pepper` | Parâmetro SSM SecureString, criado pelo dono | Segredo (32 caracteres aleatórios ou mais) para HMAC de contatos e tokens de gestão; obrigatório em produção |
| `/concursos-radar/<stage>/whatsapp-token` | Parâmetro SSM SecureString, criado pelo dono | Token da API do WhatsApp; só lido com o envio ligado |
| `/concursos-radar/<stage>/site-url` | Parâmetro SSM String, criado pela stack | URL pública do site (não é segredo) |
| `SENDING_ENABLED` | Variável de ambiente da Lambda (contexto do CDK) | `false` em todos os ambientes; só o valor literal `true` liga o envio |
| `SITE_URL`, `KIRO_EXTRACT_MODEL`, `KIRO_EXTRACT_FALLBACK_MODEL`, `PRIVACY_CONTACT_EMAIL` | Variáveis do repositório (não são segredos) | URL pública, ids de modelo e contato do titular; ver `docs/RUNBOOK.md` |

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
| Dispatch para o GitHub | Desligado por padrão. Se ligado: token por nome de parâmetro SSM, permissão de leitura só nesse nome |
| Agenda da coleta (`schedule`) | Só a branch padrão; a role OIDC de coleta confia só em `refs/heads/main`; entradas do alvo validadas por regex antes de irem para o ambiente dos passos |

## Assinatura e extração: ameaças e mitigações

| Ameaça | Mitigação |
|---|---|
| Abuso e inundação de cadastros | 5 cadastros por hora por IP (guardado só como hash), 500 por hora no total, 3 mensagens de confirmação por contato por dia; corpo de até 4096 bytes; campos desconhecidos rejeitados. Sem WAF (proibido pela regra de custo): um ataque distribuído é limitado pelo teto global de 500 por hora, que também pode barrar usuários reais durante o ataque (aceito e documentado) |
| Enumeração de contatos | Resposta 202 idêntica para contato novo, pendente, ativo ou suprimido; erros de token sempre `token_invalido`. Resíduo: a diferença de tempo entre enviar e não enviar não é mitigada |
| Roubo ou adivinhação de token | Confirmação: 256 bits aleatórios, só o SHA-256 é guardado, vale 48 horas e uma vez. Gestão: `<id>.<HMAC>` com pepper em SSM, sem armazenar, revogável ao subir `tokenVersion`. O token sai da barra de endereço depois de lido e não vai para log |
| Injeção de cabeçalho ou linha em e-mail e mensagens (CRLF) | Contato normalizado e validado: e-mail ASCII sem controle, telefone E.164; caracteres de controle e unicode rejeitados antes de qualquer modelo de mensagem |
| Cancelamento por verificador de links | `GET /api/unsubscribe` é 405; só POST cancela, inclusive o formato RFC 8058 |
| CSRF e uso por outros sites | Mesma origem, sem CORS, `Origin` do POST precisa ser o do site, `Content-Type` JSON obrigatório |
| Contorno do CloudFront pela Function URL | Cabeçalho `x-origin-verify` conferido em tempo constante, falha fechada; a Lambda repete toda validação e todo limite. Risco residual descrito em `DESIGN.md` |
| SSRF no download de edital | Script sem modelo e sem segredos: apenas https, host da allowlist verificado em cada redirecionamento, `robots.txt` respeitado, 30 s, 15 MB, só PDF ou HTML |
| Injeção de prompt no texto do edital | O modelo roda com `--trust-tools=` vazio (nenhuma ferramenta), o texto entra por stdin como dado não confiável, a saída passa por zod, plausibilidade e conferência do trecho no texto; prosa do modelo nunca é gravada |
| Dados pessoais em repouso e em log | Contato só enquanto pendente ou ativo e apagado ao cancelar; sem IP de consentimento; supressão guarda só hash; nenhum contato em log (teste vermelho e verde que falha quando um log vaza o contato); telas só mostram o contato mascarado; criptografia em repouso padrão da AWS |
| Privilégio excessivo | A API e o resumo só leem e escrevem a tabela de assinantes; a role do pipeline não alcança essa tabela; sem `Resource *` nem ação com curinga (testes em `test/infra/subscriptions-infra.test.ts`); `ses:SendEmail` só com o envio ligado e só na identidade do remetente |
| Rotas de teste em produção | `SUBSCRIPTION_MODE=sandbox` é recusado pelo CDK em produção; `/api/sandbox/outbox` responde 404 fora do modo de teste; tokens só aparecem na resposta em modo de teste |
| Envio real sem aprovação | `SENDING_ENABLED` é `false` por padrão e a fábrica de remetentes devolve o `FakeSender` salvo o valor literal `true` com configuração completa (teste vermelho e verde); com o envio desligado fora do teste o cadastro responde 503 e não guarda nada |
| Resultado de busca na web hostil ou errado | O resultado é dado não confiável: o modelo só tem `web_search` (sem `web_fetch`, sem `--trust-all-tools`), roda sem credenciais AWS e com `env -i`; a saída passa por zod por campo, plausibilidade e conferência do trecho na página baixada; só os campos buscados são lidos, e `id`, `urlOriginal` e `status` nunca mudam; valor sem fonte https é descartado; fonte fora da allowlist nunca é `confirmado`; `confirmado` exige o valor dentro do trecho e a página citar o órgão ou o número do edital; valor legado nunca é trocado por busca |
| SSRF no download da fonte da busca | Script determinístico sem modelo e sem segredos: apenas https público, sem IP literal, porta, credenciais, `localhost` ou nome interno; endereços lidos em bytes (loopback, privados, link-local, não especificado, multicast, IPv4 mapeado em forma pontuada ou hexadecimal, NAT64, 6to4, Teredo, compatível `::/96` e unique-local são recusados); a recusa também ocorre no `lookup` da própria conexão (`node:https`), sem janela entre checar e conectar; cada redirecionamento é revalidado; `robots.txt` respeitado; mesmos limites de tamanho e tempo do edital; HTML cortado em 2 milhões de caracteres e sem regex quadrática (página hostil não trava a etapa); `robots.txt` lido em fluxo com teto de 500 KB; `confirmado` exige âncora de moeda e identidade da página (órgão em palavras inteiras e número com ano) |
| Link de fonte vindo da busca na interface | Só https; abre em nova aba com `rel="noopener noreferrer"`; o texto mostra apenas o host |

## Regras para agentes

- Nunca commitar segredos.
- Perguntar ao dono antes de mudar autenticação, permissões ou produção.
- Sinalizar qualquer conflito com este documento em vez de contorná-lo.
- Produção só é implantada manualmente pelo dono (ver `docs/RUNBOOK.md`).
- Nunca enviar mensagem real, nem para teste, nem para endereço ou número do dono, sem aprovação explícita do dono. Testes e o preview usam o `FakeSender` e contatos fictícios (`example.invalid`, número `+15555550123`).
- Nunca escrever valor de segredo, id de conta ou ARN com conta; só nomes.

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
| O contato fica legível na tabela enquanto a assinatura está pendente ou ativa | É necessário para enviar; criptografia em repouso da AWS, acesso mínimo por IAM, contato nunca em log e apagado ao cancelar |
| Sem WAF, um ataque distribuído de cadastros pode esgotar o teto global de 500 por hora | O teto limita o dano e o custo; durante o ataque, usuários reais podem ver `muitas_tentativas`; o alarme de erros da Lambda avisa |
| O segredo de origem (`x-origin-verify`) não tem rotação prática | O valor não protege dados por si só (a Lambda valida tudo); rotação fica para um parâmetro SSM do dono, se o risco for considerado relevante |
| A extração com modelo real e o envio real não foram exercitados | Testes com falsos, envio desligado por padrão e passos de ativação com aprovação do dono em `docs/RUNBOOK.md` |
