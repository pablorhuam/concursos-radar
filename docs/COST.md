# Custo mensal estimado

Estimativa, não medição. Região us-east-1. Os preços unitários são ordens de grandeza de lista; confirme no Billing antes de decidir. Nenhum número abaixo foi medido em produção, porque não há produção.

## Premissas do plano

10 mil visitas por mês, 30 mil visualizações de página, cerca de 80 KB por visita, 120 execuções por mês (a cada 6 horas), cerca de 200 itens por execução, no máximo 1000 editais publicados, cerca de 0,5 GB de logs.

## Itens AWS

| Item | Cálculo | Estimativa por mês |
|---|---|---|
| CloudFront | 10 mil visitas x 80 KB = cerca de 0,8 GB; o nível gratuito cobre 1 TB e 10 milhões de requisições | US$ 0,00 a 0,10 |
| S3 | Alguns MB, versões de 30 dias, poucas milhares de requisições | menos de US$ 0,05 |
| Lambda | 120 execuções, 256 MB, arm64, segundos cada; dentro do nível gratuito | US$ 0,00 |
| DynamoDB sob demanda | Poucos milhares de leituras e escritas, TTL grátis | menos de US$ 0,05 |
| EventBridge Scheduler | 120 invocações, dentro do nível gratuito | US$ 0,00 |
| CloudWatch Logs | 0,5 GB de ingestão, retenção de 14 dias | cerca de US$ 0,25 a 0,35 |
| CloudWatch Alarms | 4 alarmes padrão, 3 primeiros no nível gratuito | cerca de US$ 0,10 |
| SQS e SNS | Praticamente sem mensagens | US$ 0,00 |
| AWS Budgets | Dois orçamentos gratuitos por conta; um aqui, só em produção | US$ 0,00 |
| Total AWS | Soma | cerca de US$ 0,40 a 0,80 |

O teto mensal é US$ 5, com alerta pelo AWS Budgets (produção com e-mail de alerta).

## Kiro headless e GitHub

120 execuções por mês x créditos por execução. Premissa de faixa: 1 a 5 créditos por execução, ou 120 a 600 créditos por mês. É uma estimativa, não foi medida (a execução real não foi comprovada). O uso da chave de API do Kiro é cobrado em créditos do plano Kiro, não na conta AWS. Os minutos do GitHub Actions são gratuitos em repositório público; em repositório privado contam na franquia do plano.

## Extração dos editais com modelo de maior precisão

Estimativa, não medição. O modelo é `claude-opus-5.5` (2,0x o crédito do Auto), com `claude-sonnet-5.5` (1,3x) como reserva; fonte dos multiplicadores: https://kiro.dev/docs/cli/chat/model-selection/. Os créditos são cobrados no plano Kiro, não na conta AWS.

Premissas (todas a confirmar com a primeira execução real):

- P1: uma chamada no Auto com cerca de 30 mil tokens de entrada (edital) e 1,5 mil de saída custa cerca de 1 crédito. Âncora: a coleta atual foi estimada em 1 a 5 créditos por execução com busca na web e vários turnos. P1 é o número menos firme; a faixa abaixo vai de 0,5 a 2 créditos.
- P2: 10 editais novos por dia (300 por mês), mais 15% de repetições por falha ou saída inválida, total de cerca de 345 chamadas por mês.
- P3: só editais ainda não extraídos entram na fila (os já extraídos ou com 3 tentativas usadas ficam de fora), no máximo 20 por execução e 4 execuções por dia, teto de 2400 chamadas por mês.

| Cenário | Cálculo | Créditos por mês |
|---|---|---|
| Opus 5.5 (escolhido) | 345 x 2,0 x P1 (1 crédito) | cerca de 690 (faixa 345 a 1380) |
| Sonnet 5.5 (reserva) | 345 x 1,3 x P1 | cerca de 450 (faixa 225 a 900) |
| Sem Opus, Haiku 4.5 | 345 x 0,4 x P1 | cerca de 140 (faixa 70 a 280) |
| Teto por limite de fila | 2400 x 2,0 x P1 | cerca de 4800 |

Diferença Opus contra Sonnet: cerca de 240 créditos por mês na premissa central. A fila inicial (backlog de editais já publicados) é drenada em 20 por execução, então o primeiro dia pode gastar até 80 chamadas. Somada à coleta (120 a 600 créditos), a faixa central fica em torno de 800 a 1300 créditos por mês. Se o plano não comportar, trocar `KIRO_EXTRACT_MODEL` para o Sonnet reduz cerca de 35% sem mudar código.

Como medir: o script grava a linha `Credits: N` que o Kiro 3.14.0 imprime no stderr de cada chamada em `out/extract-credits.log` (uma linha por chamada, com a chave do edital e o modelo), e o workflow a imprime no log. Dividir a soma pelo número de chamadas dá o P1 real.

## Como validar depois do primeiro mês

Comparar o Cost Explorer por tag `Project=concursos-radar` com a tabela acima e registrar a diferença aqui.
