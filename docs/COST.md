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

Estimativa, não medição. O modelo é `claude-opus-5.5` (2,0x o crédito do Auto), com `claude-sonnet-5.5` (1,3x) como reserva; fonte dos multiplicadores: https://kiro.dev/docs/cli/chat/model-selection/ (consultada em 2026-12-28: Opus 5.5 2,0x, Sonnet 5.5 1,3x, Haiku 5.5 0,06x, Haiku 4.5 0,4x, relativos ao Auto 1,0x). Os créditos são cobrados no plano Kiro, não na conta AWS.

Premissas (todas a confirmar com a primeira execução real):

- P1: uma chamada no Auto com cerca de 30 mil tokens de entrada (edital) e 1,5 mil de saída custa cerca de 1 crédito. Âncora: a coleta atual foi estimada em 1 a 5 créditos por execução com busca na web e vários turnos. P1 é o número menos firme; a faixa abaixo vai de 0,5 a 2 créditos.
- P2: 10 editais novos por dia (300 por mês), mais 15% de repetições por falha ou saída inválida, total de cerca de 345 chamadas por mês.
- P3: só editais ainda não extraídos entram na fila (os já extraídos ou com 3 tentativas usadas ficam de fora), no máximo 20 por execução e 4 execuções por dia, teto de 2400 chamadas por mês.

| Cenário | Cálculo | Créditos por mês |
|---|---|---|
| Opus 5.5 (escolhido) | 345 x 2,0 x P1 (1 crédito) | cerca de 690 (faixa 345 a 1380) |
| Sonnet 5.5 (reserva) | 345 x 1,3 x P1 | cerca de 450 (faixa 225 a 900) |
| Sem Opus, Haiku 4.5 | 345 x 0,4 x P1 | cerca de 140 (faixa 70 a 280) |
| Haiku 5.5 (0,06x até 100 mil tokens, 0,3x acima disso) | 345 x 0,06 x P1 | cerca de 21 (faixa 10 a 41); o edital de 30 mil tokens fica na faixa barata |
| Teto por limite de fila | 2400 x 2,0 x P1 | cerca de 4800 |

Diferença Opus contra Sonnet: cerca de 240 créditos por mês na premissa central. A fila inicial (backlog de editais já publicados) é drenada em 20 por execução, então o primeiro dia pode gastar até 80 chamadas. Somada à coleta (120 a 600 créditos), a faixa central fica em torno de 800 a 1300 créditos por mês. Se o plano não comportar, trocar `KIRO_EXTRACT_MODEL` para o Sonnet reduz cerca de 35% sem mudar código.

Como medir: o script grava a linha `Credits: N` que o Kiro 3.14.0 imprime no stderr de cada chamada em `out/extract-credits.log` (uma linha por chamada, com a chave do edital e o modelo), e o workflow a imprime no log. Dividir a soma pelo número de chamadas dá o P1 real.

## Custo adicional de assinaturas e envios

Estimativa, não medição. Preços de provedores consultados em 2026-12-28 (data de acesso), no endereço citado em cada linha. O que não foi possível verificar está dito como tal.

### Preços pesquisados

| Item | Preço | Fonte e data de acesso |
|---|---|---|
| Amazon SES, plano Essentials, envio | US$ 0,16 por 1000 e-mails (faixa de 0 a 10 milhões por mês, tarifa marginal). A página também lista os planos Pro (US$ 0,22 por 1000, mais US$ 105 por mês) e Enterprise; para este volume o Essentials é o único que faz sentido. A página informa que contas novas começam no Essentials a partir de 2026-07-21. O preço à la carte não apareceu no trecho lido: não verificado | https://aws.amazon.com/ses/pricing/ , acessado em 2026-12-28 |
| WhatsApp Business Platform, Brasil, tabela em USD, vigente desde 2026-10-01 | Marketing US$ 0,0625 por mensagem; utilidade US$ 0,0068; autenticação US$ 0,0068; serviço US$ 0,0068 (as primeiras 1000 mensagens de serviço por mês e por número são grátis). Em BRL a mesma tabela traz marketing R$ 0,3217 e utilidade R$ 0,035 | Tabela de preços em planilha, ligada pela página https://developers.facebook.com/docs/whatsapp/pricing/ (e interativa em https://business.whatsapp.com/products/platform-pricing), acessada em 2026-12-28 |
| WhatsApp, calendário de preços | A página anuncia tabelas novas a partir de 2027-01-01; no trecho lido, o cartão em USD muda para Índia e Indonésia e não cita o Brasil. Conferir em 2027-01-01. Não verificado para o Brasil | https://developers.facebook.com/docs/whatsapp/pricing/ , acessada em 2026-12-28 |
| Twilio (provedor de soluções) | Taxa da Twilio de US$ 0,005 por mensagem, somada à tarifa da Meta (a calculadora mostrava US$ 0,0034 de Meta para o país padrão dela; o valor para o Brasil não foi lido). Mensagens dentro da janela de atendimento não pagam a tarifa da Meta | https://www.twilio.com/en-us/whatsapp/pricing , acessado em 2026-12-28 |
| Infobip (provedor de soluções), Brasil | US$ 0,009909 por mensagem de utilidade e de autenticação e US$ 0,096449 por mensagem de marketing, por mensagem e já com a tarifa da Meta (cerca de 46 por cento e 54 por cento acima da tabela da Meta). Atualizada em 2026-12-22 pela própria página | https://www.infobip.com/whatsapp-business/pricing , acessado em 2026-12-28 |
| Zenvia e Gupshup | Não verificado: as páginas de preço não puderam ser lidas (redirecionamento para outro domínio, página sem texto de preço ou 404). Nenhum número foi usado | tentativas em 2026-12-28 |
| Kiro, preço em dinheiro do crédito | Não verificado: a página de preços não trouxe o valor do crédito. Os custos de extração ficam em créditos | https://kiro.dev/pricing/ , acessada em 2026-12-28 |

Regras da Meta que importam (mesma página): o envio fora da janela de atendimento de 24 horas exige modelo aprovado e opt-in; a categoria (utilidade, marketing) é decidida pela Meta e não por nós; um resumo de concursos tem boa chance de ser classificado como marketing, então o cenário padrão abaixo usa marketing e mostra utilidade como cenário otimista. Mensagem de serviço dentro da janela aberta pelo usuário é grátis até 1000 por mês, mas o resumo agendado quase nunca cai dentro dessa janela, e o plano não conta com isso.

### Premissas

- Assinantes ativos: 100, 1000 e 5000.
- Mensagens por assinante por mês, pela frequência escolhida e só quando há edital novo que combina com os filtros: `cada-atualizacao` cerca de 60 (metade das 120 rodadas), `diaria` cerca de 25, `semanal` cerca de 4,3. Mistura assumida: 20 por cento, 50 por cento e 30 por cento, o que dá cerca de 26 mensagens por assinante por mês. A confirmação inicial (uma mensagem por pessoa, mais reenvios) é desprezível.
- Mistura de canais: só e-mail; 70 por cento e-mail e 30 por cento WhatsApp; e o caso extremo de 100 por cento WhatsApp (para dimensionar o risco).
- 120 execuções do pipeline por mês, como antes; extração: 345 chamadas por mês (seção anterior).
- Cada e-mail e cada mensagem tem o mesmo número de resumos; tamanho de e-mail pequeno (texto, até 20 itens), sem anexos.

### Cenários (mensagens por mês, em US$)

E-mail a US$ 0,16 por 1000. WhatsApp pela API direta da Meta, tabela do Brasil.

| Assinantes | Canais | E-mails | Mensagens WhatsApp | E-mail | WhatsApp como marketing | WhatsApp como utilidade | Total mensageria (marketing) |
|---|---|---|---|---|---|---|---|
| 100 | só e-mail | 2600 | 0 | 0,42 | 0 | 0 | 0,42 |
| 100 | 70 e-mail, 30 WhatsApp | 1820 | 780 | 0,29 | 48,75 | 5,30 | 49,04 |
| 100 | só WhatsApp | 0 | 2600 | 0 | 162,50 | 17,68 | 162,50 |
| 1000 | só e-mail | 26000 | 0 | 4,16 | 0 | 0 | 4,16 |
| 1000 | 70 e-mail, 30 WhatsApp | 18200 | 7800 | 2,91 | 487,50 | 53,04 | 490,41 |
| 1000 | só WhatsApp | 0 | 26000 | 0 | 1625,00 | 176,80 | 1625,00 |
| 5000 | só e-mail | 130000 | 0 | 20,80 | 0 | 0 | 20,80 |
| 5000 | 70 e-mail, 30 WhatsApp | 91000 | 39000 | 14,56 | 2437,50 | 265,20 | 2452,06 |
| 5000 | só WhatsApp | 0 | 130000 | 0 | 8125,00 | 884,00 | 8125,00 |

Com Twilio, some US$ 0,005 por mensagem (por exemplo, 7800 mensagens custam mais US$ 39,00). Com Infobip, a mensagem de marketing sai a US$ 0,096449 e a de utilidade a US$ 0,009909.

### Aumento da conta AWS (sem mensageria)

| Item | Cálculo | Estimativa por mês |
|---|---|---|
| Lambda (API e resumo) | Poucas dezenas de milhares de invocações, 256 MB, arm64, no nível gratuito | US$ 0,00 |
| DynamoDB sob demanda (assinantes) | 120 varreduras do resumo por mês (cerca de 10 MB cada em 5000 assinantes) mais 1 escrita por mensagem enviada; ordem de centavos | menos de US$ 0,15 |
| CloudFront (rota `/api/*`) | Alguns milhares de requisições, dentro do nível gratuito | US$ 0,00 |
| CloudWatch Logs | Mais 0,1 a 0,3 GB de ingestão | US$ 0,05 a 0,15 |
| CloudWatch Alarms | Dois alarmes novos de erro de Lambda (3 alarmes são gratuitos, hoje há 4 e passariam a 6) | cerca de US$ 0,20 |
| Aumento total AWS | Soma | cerca de US$ 0,30 a 0,60 |

Total AWS depois desta rodada: US$ 0,40 a 0,80 de antes mais US$ 0,30 a 0,60, ou **cerca de US$ 0,70 a 1,40 por mês**, sem mensageria. Os preços unitários do DynamoDB e do CloudWatch são ordens de grandeza de lista lembradas, não consultadas hoje; confirmar no Billing.

### Extração com modelo de maior precisão

Opus 5.5: cerca de 690 créditos Kiro por mês (faixa 345 a 1380), Sonnet 5.5 cerca de 450 e Haiku 5.5 cerca de 21 (seção acima). O valor em dinheiro depende do plano do dono e não foi verificado; não entra no teto de US$ 5 da conta AWS.

### Impacto no teto de US$ 5 por mês

| Cenário | AWS | Mensageria | Total na conta AWS ou provedores | Cabe no teto de US$ 5 |
|---|---|---|---|---|
| Só e-mail, 100 assinantes | 0,70 a 1,40 | 0,42 | 1,12 a 1,82 | Sim |
| Só e-mail, 1000 assinantes | 0,70 a 1,40 | 4,16 | 4,86 a 5,56 | No limite: cerca de 900 assinantes enchem o teto |
| Só e-mail, 5000 assinantes | 0,70 a 1,40 | 20,80 | 21,50 a 22,20 | Não |
| WhatsApp (qualquer cenário com WhatsApp acima) | 0,70 a 1,40 | 49 a 8125 como marketing | muito acima | Não: um único assinante de WhatsApp por resumo diário custa cerca de US$ 1,56 por mês como marketing |

O SES é cobrado na conta AWS e entra no AWS Budgets. A tarifa do WhatsApp é cobrada pela Meta (ou pelo provedor) fora da conta AWS e **não** aparece no AWS Budgets: o teto de US$ 5 não a vigia.

### Conclusão e mitigações

- **E-mail primeiro.** Só e-mail cabe no teto até cerca de 900 assinantes ativos com 26 mensagens por mês.
- **O WhatsApp estoura o teto**: 30 assinantes de WhatsApp com resumo diário já custam cerca de US$ 47 por mês como marketing. Por isso o envio real de WhatsApp só deve ser ligado com um orçamento mensal de mensagens definido pelo dono e com as restrições abaixo.
- Mitigações propostas (ficam como padrão de produto até o dono decidir; nenhuma está implementada no código desta rodada, o envio real está desligado): (1) WhatsApp só para `diaria` e `semanal` (caso `semanal`: 4,3 mensagens, cerca de US$ 0,27 por assinante como marketing e US$ 0,03 como utilidade); (2) teto mensal de mensagens de WhatsApp com alarme, a ser criado junto com a ativação (nome sugerido: métrica `ConcursosRadar/WhatsAppMessages`); (3) tentar a categoria utilidade para o resumo pedido pelo próprio usuário, medindo a classificação real da Meta no primeiro envio; (4) cobrar fora da conta AWS, com um orçamento próprio no Meta Business.
- **Provedor recomendado: API de nuvem direta da Meta**, sem provedor de soluções. É o que o código chama (`WHATSAPP_GRAPH_VERSION`), não há taxa extra por mensagem, e os provedores verificados somam de 46 a 54 por cento (Infobip) ou US$ 0,005 fixo por mensagem (Twilio). Um provedor só compensa se o dono quiser suporte, painel ou a verificação do negócio feita por terceiros. O custo da alternativa direta é operar o cadastro do negócio na Meta e a aprovação dos modelos.

## Como validar depois do primeiro mês

Comparar o Cost Explorer por tag `Project=concursos-radar` com a tabela acima e registrar a diferença aqui. Para a mensageria, comparar a fatura do SES e o relatório de mensagens da Meta com a tabela de cenários.

## Busca na web para campos faltantes

Estimativa, não medição. Nenhuma chamada de busca real foi executada: o valor só será medido na primeira coleta real depois do merge na `main`.

Referências medidas com `claude-opus-5.5`: coleta 0,99 crédito por execução e extração 1,20 crédito por edital. Premissa: uma chamada de busca (vários turnos com `web_search`, sem baixar páginas pelo modelo) custa de 1,0 a 1,5 crédito, parecida com a coleta, que também usa a busca. Teto por desenho: 5 buscas por execução, 4 execuções por dia, 30 dias, ou 600 chamadas por mês, cerca de 600 a 900 créditos no pior caso. Caso típico: só editais já tentados na extração e com campo-chave ausente entram, então bem menos que o teto. O total não entra na conta AWS e deve ser comparado com a linha `Credits` do primeiro run (`docs/RUNBOOK.md`, seção 15).
