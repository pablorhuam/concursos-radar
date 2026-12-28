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
