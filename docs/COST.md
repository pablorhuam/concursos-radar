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

## Como validar depois do primeiro mês

Comparar o Cost Explorer por tag `Project=concursos-radar` com a tabela acima e registrar a diferença aqui.
