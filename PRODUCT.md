# PRODUCT.md

> Decisões aprovadas pelo dono em 2026-12-27.
>
> Decisões D10 a D19 e as linhas de assinatura, filtros e extração: tomadas em 2026-12-28 pelo agente a partir do pedido do dono (branch `feat/assinaturas-extracao`, PR empilhado). Valem como padrão vigente; o dono as confirma ou altera na revisão do PR, e nada nelas depende de resposta para o trabalho prosseguir.

## O que faz

Webpage pública que lista concursos públicos e processos seletivos recentemente abertos, com a lista atualizada a cada 6 horas. Filtra por carreira, nível, escolaridade, cargo, cidade, estado, órgão e esfera. Cada edital mostra inscrições, data da prova, taxa, período de isenção da taxa e remuneração, extraídos do edital oficial por IA, com a indicação honesta de "Não extraído" ou "Não confirmado" quando não há certeza. Quem quiser pode assinar por e-mail ou WhatsApp para receber os concursos que combinam com seus filtros, na frequência que escolher. Cada item leva ao edital oficial.

## Quem serve

Pessoas que procuram concursos públicos, principalmente no iPhone, muitas vezes com uma mão e ao ar livre. A lista é pública, sem login. A assinatura exige só um contato (e-mail ou WhatsApp) e o consentimento explícito.

## Fluxos centrais

1. Abrir a página e ver os concursos abertos, do mais novo ao mais antigo, com prazo de inscrição e dias restantes.
2. Filtrar por carreira, nível, escolaridade, cargo, cidade, estado, órgão e esfera, todos combináveis, e ver as contagens atualizarem. O filtro fica na URL.
3. Ler no cartão as inscrições, a data da prova, a taxa, o período de isenção e a remuneração, ou ver que o campo não foi extraído e abrir o edital oficial.
4. Abrir o edital oficial pelo botão do cartão.
5. Ver "Atualizado em dd/mm hh:mm (horário de Brasília)" e um aviso quando os dados têm mais de 12 horas, sem esconder o dado velho.
6. Assinar com os filtros atuais, confirmar pelo link recebido (dupla confirmação), gerenciar a assinatura (frequência, filtros, contato) e cancelar com um toque, por qualquer mensagem recebida.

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
| D8 | A lista é pública e somente leitura. A única superfície de escrita do público são os endpoints de assinatura em `/api/*` (D11): cadastro, confirmação, gestão e cancelamento. Contas, senhas e comentários continuam fora. |
| D9 | Aviso visível quando os dados estão velhos (mais de 12 horas), sem esconder o dado velho. Teto mensal de US$ 5 com alerta (AWS Budgets, em produção com e-mail de alerta). |
| D10 | Canais da assinatura: e-mail (Amazon SES) e WhatsApp (plataforma oficial WhatsApp Business). Outros canais ficam fora. |
| D11 | Assinatura por API em `/api/*` atrás do mesmo CloudFront (mesma origem, sem CORS), Lambda com DynamoDB sob demanda. Detalhes e alternativa descartada em `DESIGN.md`. |
| D12 | Frequências: `cada-atualizacao` (a cada rodada de 6 horas, só quando há edital novo que combina), `diaria` (janela vira às 08:00 de Brasília, a mensagem sai na primeira rodada depois disso, 12:30 UTC) e `semanal` (segunda-feira, mesma regra). Janela sem edital novo não gera mensagem. Alternativa descartada: horário livre por assinante, que exigiria um agendador por assinante e custo fixo maior. |
| D13 | Dupla confirmação (double opt-in): nada é enviado antes de o contato confirmar o link. O cadastro não confirmado expira em 48 horas. Consentimento explícito, caixa desmarcada, texto versionado (`2026-01`). |
| D14 | Cancelamento com um toque em toda mensagem; quem cancelou não volta a assinar pelo site (o contato fica só como hash para não receber de novo). Reativar é passo manual do dono. Alternativa descartada: permitir reassinar de imediato, que reabriria o envio para um contato que pediu para sair. |
| D15 | A assinatura herda os filtros da página (carreira, nível, estado, esfera, cidade, órgão, escolaridade, cargo) e o resumo respeita esses filtros. Cada resumo traz no máximo 20 editais, mais uma linha "+N no site". Um edital já enviado a uma assinatura não é reenviado. |
| D16 | Cinco campos por edital (inscrições, data da prova, taxa, período de isenção, remuneração), mais cargo, nível, escolaridade, cidade, estado e órgão para os filtros. Quando a extração falta, a página diz "Não extraído" (ou "Extração em andamento"); valor de baixa confiança aparece como "Não confirmado" e manda conferir no edital pelo link único "Ver edital oficial" do cartão (um só por cartão, destacado quando falta campo). Nunca se inventa valor. |
| D17 | A extração é feita por IA (Kiro headless, `claude-opus-5.5`, reserva `claude-sonnet-5.5`) sobre o texto do edital baixado por script determinístico, com confiança e validação por campo. Limiar de publicação: confiança maior ou igual a 0,85, validação ok e trecho-fonte confirmado no texto. Abaixo disso o valor sai como "Não confirmado". Os ids 5.5 são inferidos e serão confirmados na primeira execução real. Alternativas descartadas: Sonnet como padrão (mais barato, menos preciso), Opus 4.8 (único id comprovado na documentação, mas mais antigo). |
| D18 | Envio real desligado por padrão em todos os ambientes (`SENDING_ENABLED=false`). O preview roda em modo de teste: o link de confirmação aparece na tela, a mensagem vai para uma caixa de saída falsa e um aviso diz que nada é enviado. Ligar o envio real exige aprovação do dono, identidade SES verificada, conta WhatsApp Business com modelos aprovados e credenciais cadastradas pelo dono (`docs/RUNBOOK.md`). |
| D19 | Controlador dos dados (LGPD): o dono do repositório. Contato do titular: variável `PRIVACY_CONTACT_EMAIL` (só o nome; o dono informa o valor). Enquanto não houver valor, vale o texto padrão que aponta para as issues do repositório e a página de privacidade diz que o contato será publicado antes de ligar o envio real. Detalhes em `docs/LGPD.md`. Isto é plano de engenharia, não parecer jurídico. |
| D20 | Quando o edital não preenche um campo, o site tenta achá-lo por busca na web e o marca como "Via busca na web", com a fonte, a confiança e a nota "confira no edital". O edital tem precedência: valor dele nunca é sobrescrito pela busca e uma extração posterior do edital substitui o valor da busca. Campo sem fonte continua "Não extraído". O exemplo do dono nunca é dado fixo no código: ele só aparece se a busca o trouxer com fonte. Limites: 5 buscas por execução e 3 tentativas por edital. Alternativa descartada: preencher sem marcar a origem, que misturaria o que o edital diz com o que a busca achou. Consequência: o card mostra mais campos, mas todo valor de busca manda conferir no edital. Decisão do agente a partir do pedido do dono (branch `feat/busca-campos-faltantes`); o dono a confirma ou altera na revisão do PR e nada depende de resposta. |
| Headless | A coleta e a classificação usam Kiro headless com a tool de busca na web. É a fonte principal, porque as páginas públicas do DOU proíbem robôs (`Disallow: /` no robots.txt do in.gov.br) e o INLABS exige conta autorizada. O coletor determinístico do DOU existe, mas fica desligado por padrão. |

## Não-objetivos

Licitações, contas e senhas, comentários, concursos municipais (fase 2), outros canais além de e-mail e WhatsApp, envio em horário livre por assinante e escrita pelo público além da assinatura (D8). Notificações e filtros adicionais deixaram de ser não-objetivos nesta rodada.

## Limitações conhecidas e mitigações

| Limitação | Mitigação |
|---|---|
| A execução real do Kiro headless não foi comprovada (sem `kiro-cli` e sem chave na sessão de desenvolvimento) | O script e todo o caminho de fallback são testados com um `kiro-cli` falso; o workflow só roda com `KIRO_API_KEY`; sem ela a fonte fica "ignorado" em `meta.json` e o último JSON publicado permanece |
| Safari real do iOS não foi testado | Os testes usam Chromium real com viewport e user agent de iPhone 13; alvos de toque, fontes, safe areas e rolagem são verificados nesse modo |
| O parser do DOU nunca viu dados reais (INLABS exige conta) | Teste de contrato com amostra montada pelo formato documentado, coletor desligado por padrão, fallback mantém o JSON anterior |
| A saída do headless pode errar ou conter texto hostil | Validação zod, allowlist de domínios, limites de tamanho, texto tratado como dado; item inválido é rejeitado sem derrubar os demais |
| Execuções sobrepostas | Lock condicional no DynamoDB com TTL (a cota de concorrência da conta impede reservar concorrência) |
| O preview exibe dados de amostra | Banner fixo "Dados de amostra, não são editais reais" e `meta.sample=true`; execuções sem dados nunca sobrescrevem a amostra |
| Envio real de e-mail e WhatsApp está desligado até o dono aprovar e cadastrar as credenciais | Provedor atrás de interface com envio falso por padrão; modo de teste no preview com caixa de saída visível; cadastro fora do modo de teste responde 503 e não guarda nada enquanto o envio estiver desligado; passos e nomes em `docs/RUNBOOK.md` |
| A extração com modelo real nunca rodou (sem `kiro-cli` e sem chave nesta sessão), e o id `claude-opus-5.5` é inferido | Testes com `kiro-cli` falso cobrem validação, limiar, fallback e reprocessamento; id recusado cai no modelo de reserva e depois em "Não extraído" sem derrubar a publicação; `KIRO_EXTRACT_MODEL` troca o id sem mudar código; a linha `Credits` do primeiro run confirma modelo e custo |
| Modelos de mensagem do WhatsApp precisam de aprovação da Meta, e a categoria (utilidade ou marketing) é decidida pela Meta | `docs/COST.md` calcula os dois casos; cenário padrão usa o preço de marketing (o mais caro); WhatsApp pode ficar restrito a `diaria` e `semanal` com teto de mensagens |
| Dados de contato são dados pessoais | Minimização, hash para quem cancelou, contato apagado ao cancelar, retenção curta e nada de contato em logs (`docs/LGPD.md`, `SECURITY.md`) |
| Safari real do iOS e leitor de tela não foram testados nas telas novas | Chromium com emulação de iPhone 13, axe sem violações sérias e teclado; fica registrado como não testado em `docs/ACCEPTANCE.md` |
