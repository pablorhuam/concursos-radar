# DESIGN.md

> Decisões aprovadas pelo dono em 2026-12-27.

## Princípios de arquitetura

Serverless e barata: S3 privado atrás do CloudFront (OAC), uma Lambda, uma tabela DynamoDB sob demanda, EventBridge Scheduler. Sem WAF, NAT, VPC, RDS, API Gateway ou balanceador (regra estática em `scripts/check-iac-rules.mjs`, com prova vermelho/verde). Núcleo puro em `src/core`, handlers finos em `src/pipeline`, site estático em `web/`.

```mermaid
flowchart LR
  EB[EventBridge Scheduler<br/>rate 6 hours] -->|mode collect| L[Lambda pipeline]
  L -->|lock condicional| D[(DynamoDB items + lock)]
  L -->|workflow_dispatch<br/>token no SSM| GH[GitHub Actions<br/>collect-headless]
  GH -->|kiro-cli headless<br/>web_search| K[Kiro]
  GH -->|inbox/editais-*.json| S[(S3 privado)]
  GH -->|invoke mode ingest| L
  L -->|versions/ copia para live| S
  S -->|OAC| CF[CloudFront]
  CF --> U[Página estática]
  EB -.falha.-> Q1[SQS DLQ]
  L -.falha async.-> Q2[SQS DLQ]
  Q1 & Q2 & L --> A[Alarmes CloudWatch + SNS]
```

## Por que Lambda e não Step Functions

O fluxo é curto e linear (coletar, deduplicar, publicar), roda em segundos e tem retry simples em código (`src/pipeline/retry.ts`). Step Functions acrescentaria custo por transição, um segundo artefato de IaC e mais pontos de falha sem ganho de visibilidade que os logs e as métricas já não deem.

## Onde roda o headless

O Kiro headless roda em um workflow do GitHub Actions (`.github/workflows/collect-headless.yml`) disparado pela Lambda via `workflow_dispatch`, com o token de dispatch lido do SSM (apenas o nome do parâmetro está na IaC).

| Opção | Custo | Problema |
|---|---|---|
| GitHub Actions (escolhida) | Minutos grátis em repositório público; a chave Kiro é cobrada no plano Kiro | Dependência do GitHub; mitigada pelo fallback que mantém o último JSON |
| CodeBuild | Cerca de US$ 3 por mês para 120 execuções | Custo fixo maior que todo o resto da conta e mais IaC |
| Lambda em contêiner | Pouco | Empacotar o `kiro-cli` e respeitar o limite de 15 minutos; imagem para manter |

Limites: Lambda 256 MB, timeout de 5 minutos; retry de 3 tentativas com espera exponencial por fonte; scheduler com 2 tentativas e idade máxima de 1 hora; no máximo 200 itens e 1 MB por saída do headless; no máximo 20 arquivos de inbox por execução.

## Extração de campos do edital (R3 e R4)

Fluxo no mesmo workflow, sempre antes de qualquer credencial AWS: (1) `scripts/fetch-edital-text.mjs` baixa o edital oficial sem modelo e sem segredos (https, host na allowlist em cada redirecionamento, `robots.txt` do host para o agente `ConcursosRadarBot`, 30 s, 15 MB, só PDF ou HTML, `pdftotext -layout` para PDF, 120 mil caracteres, no máximo 20 editais por execução); (2) `scripts/headless-extract.sh` chama o Kiro uma vez por edital, com `--model "$KIRO_EXTRACT_MODEL"` e `--trust-tools=` vazio (nenhuma ferramenta: o texto entra só por stdin, delimitado como dado não confiável); (3) o ingest (`src/pipeline/handler.ts`, `src/core/extraction.ts`) valida cada campo e publica `extracao` no `editais.json`.

Por que o download é um script: o `web_fetch` do Kiro só lê `text/html` (PDF falha) e um documento hostil não pode comandar ferramentas. Os arquivos de extração e o texto lido sobem para `inbox/extractions/<chave>.json` e `inbox/edital-text/<chave>.txt`; a chave é `sha256(urlOriginal)` (32 hex), então o script não precisa conhecer o `id` (que só existe após o dedupe).

Regras de validação por campo (`validateExtraction`): esquema zod; datas reais dentro de `[publicadoEm - 1 ano, publicadoEm + 3 anos]`; inscrição de abertura antes do fim, prova depois da abertura, fim da isenção até o fim das inscrições; taxa de 0 a 1000 e remuneração de 500 a 100000, com mínimo menor ou igual ao máximo; UF entre as 27; texto sem marcação, URL ou caracteres de controle e com limite de tamanho; o `trecho` citado precisa aparecer literalmente no texto baixado (espaços normalizados), senão a confiança vira no máximo 0,5. Limiar `CONFIDENCE_PUBLISH = 0.85`: confiança maior ou igual a 0,85, validação ok e trecho verificado resultam em `confirmado`; qualquer outro caso publica o valor marcado `nao_confirmado` (ou descarta se o esquema é inválido ou o valor é implausível). Prosa do modelo nunca é gravada.

Precedência: `id`, `urlOriginal`, `status` e os campos legados nunca mudam por causa do modelo. Um valor não confirmado que contradiz o que uma fonte determinística já informou é descartado. Um campo já `confirmado` não é rebaixado por uma nova execução pior. Quem lê usa `extracao` primeiro e o campo legado depois.

Fallback e reprocessamento: falha de leitura do documento (`robots`, `sem_texto`, `tipo`, `tamanho`, rede) ou saída inválida do modelo gasta uma de 3 tentativas do edital (`extracaoTentativas`) e o marca `nao_extraido`; ele volta à fila na próxima execução até esgotar as tentativas. Falha do `kiro-cli` (queda, tempo esgotado, modelo recusado) não gasta tentativa. Nenhuma falha de extração impede a publicação dos editais coletados. A lista de editais publicados vem de `vars.SITE_URL` (variável do repositório, URL pública do site); sem ela só os candidatos novos são processados.

### Decisão: modelo da extração

Escolha: `claude-opus-5.5` (Claude Opus 5.5, 2,0x), com `claude-sonnet-5.5` (1,3x) em `KIRO_EXTRACT_FALLBACK_MODEL` quando o primário é recusado ou está indisponível. Alternativa descartada: Opus 5 e 4.x (2,2x, mais caros e mais antigos), Fable 5.x (6x, só Enterprise) e GPT-5.6 Sol (4,4x). Sonnet como padrão economizaria 35%, mas a tarefa pede a maior precisão com custo contido (o requisito é "modelo de maior precisão, não precisa ser o último"). Opus 5.5 é o Opus mais barato da tabela. `--effort` não é usado: os níveis aceitos dependem do modelo e a documentação não lista os do 5.5.

Fontes: tabela de modelos e multiplicadores em https://kiro.dev/docs/cli/chat/model-selection/ ; flag `--model <id>` em https://kiro.dev/docs/cli/headless/ ; formato do id (minúsculas, hífen, versão com ponto) em https://kiro.dev/docs/models/ , exemplo `kiro-cli settings chat.defaultModel claude-opus-4.8`. **Não verificado:** a documentação traz literalmente apenas `claude-opus-4.8`; `claude-opus-5.5` e `claude-sonnet-5.5` seguem o mesmo padrão, mas nenhuma página consultada os lista como id de CLI. Por isso o id é a variável `KIRO_EXTRACT_MODEL` (padrão no script e no workflow: `claude-opus-5.5`). Se ambos forem recusados, a extração falha inteira (código 10, aviso no workflow) e a publicação segue. Para trocar, defina a variável do repositório; `claude-opus-4.8` é o único id comprovado na documentação.

## Fallback

Se a busca falha, a chave não existe, o token não existe ou a saída é inválida: a fonte `headless` fica `ignorado` ou `erro` em `meta.json`, o `editais.json` anterior permanece byte a byte e a página mostra o aviso de dado velho após 12 horas. Alarme `NoSuccessIn13h` avisa.

## Modelo de dados

`editais.json` é `{"editais":[Edital]}` (o formato antigo de array simples ainda é lido). `meta.json` traz `generatedAt`, `lastSuccessAt`, `sample`, `banner` opcional e `sources` com status por fonte (`ok`, `erro`, `ignorado`). Contratos em `src/core/schema.ts` (zod), compartilhados pelo pipeline e pelo cliente (teste de contrato `test/unit/web-data.test.ts`).

A tabela DynamoDB `concursos-radar-<stage>-items` tem chave `id`, atributos `hash` e `data` e TTL de 120 dias. O item `lock#pipeline` da mesma tabela é o lock de execução (`owner`, `expiresAt`, `ttl`).

## Classificação

1. Regras por palavra-chave sobre o nome do cargo (`taxonomy/carreiras.json`, ordem é prioridade).
2. O prompt de coleta pede `carreiraId` por cargo, da lista fechada. O ingest só usa esse valor para cargos que nenhuma regra classificou e só se o id está na lista; id inválido vira `outras`. O texto bruto do modelo nunca é gravado.
3. O modo `classify` (prompt separado) existe no script e no pipeline, mas o workflow de coleta chama apenas `collect`.

## Deduplicação

Chave primária por órgão, número e ano do edital e fonte; chave secundária por título normalizado. Prorrogação atualiza `inscricoesAte`. Escritas no DynamoDB são condicionais por hash de conteúdo; conflito é contado, não fatal.

O DynamoDB não é a única memória do que o site serve. Antes de mesclar, os itens do `editais.json` publicado que o armazenamento não conhece são semeados nele (exceto quando `meta.json` marca dados de amostra), então uma tabela vazia ou trocada não faz uma execução bem-sucedida publicar menos itens; só a janela de 30 dias remove itens. Entre fontes, o item do headless não sobrescreve um registro de fonte determinística (só preenche banca, município e vagas ausentes); quando uma fonte determinística confirma um registro criado pelo headless, ela o assume e o `id` permanece.

## Lock contra execuções sobrepostas

A conta real tem cota de concorrência 10 e rejeita qualquer reserva (`ReservedConcurrentExecutions=1` falhou no deploy). A reserva ficou desligada por padrão (só com `-c reservedConcurrency=<número positivo>`). No lugar, `runPipeline` adquire um item de lock condicional (`attribute_not_exists(id) OR expiresAt < :now`) com validade de 360 segundos, maior que o timeout de 5 minutos, e o libera em `finally`. Se o lock está em uso, a execução registra o motivo e sai sem tocar em dados. Um lock de execução que caiu expira sozinho, e o TTL do DynamoDB só faz a limpeza.

## Publicação atômica

Primeiro grava cópias imutáveis em `versions/<timestamp>/`, depois troca os arquivos ao vivo por cópia no servidor (`editais.json`, depois `meta.json`). Falha antes da primeira cópia deixa o ao vivo intocado. Um conjunto vazio ou inválido nunca é publicado.

## Convenções

TypeScript estrito, ESM, imports relativos com `.js`. Interface em português, sem script inline (CSP `default-src 'self'`). Fontes do sistema, um acento verde-azulado, alvos de toque de pelo menos 44 px, texto de pelo menos 16 px, filtros em uma folha inferior na zona do polegar.

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| Entre a cópia de `editais.json` e a de `meta.json` os dois podem divergir por instantes (S3 não tem transação entre objetos) | A ordem é fixa e a página trata `meta` ausente ou antigo; a janela dura milissegundos |
| Um preview só: a URL mostra a última branch implantada | Execuções do preview são serializadas por grupo de concorrência |
| `edu.br` está na allowlist | A lista é um arquivo versionado, fácil de ajustar (D4, D5) |
