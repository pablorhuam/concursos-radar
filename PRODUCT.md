# PRODUCT.md

> Decisões aprovadas pelo dono em 2026-12-27.

## O que faz

Webpage pública que lista concursos públicos e processos seletivos recentemente abertos, filtrável por carreira, com a lista atualizada a cada 6 horas. Cada item leva ao edital oficial.

## Quem serve

Pessoas que procuram concursos públicos, principalmente no iPhone, muitas vezes com uma mão e ao ar livre. A página é pública e somente leitura, sem login.

## Fluxos centrais

1. Abrir a página e ver os concursos abertos, do mais novo ao mais antigo, com prazo de inscrição e dias restantes.
2. Filtrar por uma ou mais carreiras (mais UF e esfera) e ver a contagem atualizar. O filtro fica na URL.
3. Abrir o edital oficial pelo botão do cartão.
4. Ver "Atualizado em dd/mm hh:mm (horário de Brasília)" e um aviso quando os dados têm mais de 12 horas, sem esconder o dado velho.

## Decisões adotadas

| ID | Decisão |
|---|---|
| D1 | Escopo é concurso público e processo seletivo público. Licitação e PNCP ficam fora. |
| D2 | Fase 1: esfera federal e estadual. Municipal e Querido Diário ficam para a fase 2. |
| D3 | Recente = publicado nos últimos 30 dias, e inscrições não encerradas quando a data é conhecida. |
| D4 | Taxonomia de carreiras ajustável em `taxonomy/carreiras.json`, lista fechada com "Outras". |
| D5 | Só órgãos públicos e bancas organizadoras conhecidas (allowlist em `taxonomy/allowed-hosts.json`). |
| D6 | O endereço é a URL do CloudFront (sem domínio próprio). |
| D7 | Regras por palavra-chave primeiro; o Kiro headless complementa o que as regras não classificam. |
| D8 | A página é pública e somente leitura. |
| D9 | Aviso visível quando os dados estão velhos (mais de 12 horas), sem esconder o dado velho. Teto mensal de US$ 5 com alerta (AWS Budgets, em produção com e-mail de alerta). |
| Headless | A coleta e a classificação usam Kiro headless com a tool de busca na web. É a fonte principal, porque as páginas públicas do DOU proíbem robôs (`Disallow: /` no robots.txt do in.gov.br) e o INLABS exige conta autorizada. O coletor determinístico do DOU existe, mas fica desligado por padrão. |

## Não-objetivos

Licitações, contas de usuário, notificações, comentários, escrita pelo público, concursos municipais (fase 2).

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| A execução real do Kiro headless não foi comprovada (sem `kiro-cli` e sem chave na sessão de desenvolvimento) | O script e todo o caminho de fallback são testados com um `kiro-cli` falso; o workflow só roda com `KIRO_API_KEY`; sem ela a fonte fica "ignorado" em `meta.json` e o último JSON publicado permanece |
| Safari real do iOS não foi testado | Os testes usam Chromium real com viewport e user agent de iPhone 13; alvos de toque, fontes, safe areas e rolagem são verificados nesse modo |
| O parser do DOU nunca viu dados reais (INLABS exige conta) | Teste de contrato com amostra montada pelo formato documentado, coletor desligado por padrão, fallback mantém o JSON anterior |
| A saída do headless pode errar ou conter texto hostil | Validação zod, allowlist de domínios, limites de tamanho, texto tratado como dado; item inválido é rejeitado sem derrubar os demais |
| Execuções sobrepostas | Lock condicional no DynamoDB com TTL (a cota de concorrência da conta impede reservar concorrência) |
| O preview exibe dados de amostra | Banner fixo "Dados de amostra, não são editais reais" e `meta.sample=true`; execuções sem dados nunca sobrescrevem a amostra |
