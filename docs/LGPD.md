# LGPD: plano de tratamento de dados da assinatura

> Plano de engenharia, não parecer jurídico. Escrito em 2026-12-28 a partir do código desta branch. Deve ficar consistente com `web/privacidade.html` (o teste `test/unit/web-privacidade.test.ts` confere os números e `test/infra/docs.test.ts` confere este arquivo contra o código).

## Escopo

Só a assinatura (e-mail ou WhatsApp) trata dado pessoal. Navegar pela lista não exige cadastro e não grava dado pessoal. O envio real está desligado (`PRODUCT.md`, D18): hoje nenhum contato real é coletado fora do ambiente de teste, e o ambiente de teste usa contatos fictícios.

## Decisão registrada: controlador e contato do titular

| Item | Decisão |
|---|---|
| Controlador | O dono do repositório, pessoa que opera o site (D19 em `PRODUCT.md`). O agente que escreveu o código não é controlador nem operador |
| Canal de contato do titular | Variável de repositório `PRIVACY_CONTACT_EMAIL`, só o nome registrado aqui; o dono informa o valor (um e-mail ou caixa que ele leia) |
| Texto padrão enquanto não houver valor | A página de privacidade diz que o responsável é o dono do site e que pedidos podem ser abertos nas issues do repositório `pablorhuam/concursos-radar`, no GitHub, e que o e-mail será publicado antes de o envio real ser ligado |
| Fundamento | A LGPD pede um canal de comunicação com o titular e a identificação do controlador; a evidência do repositório mostra o dono como quem opera e aprova, e nenhum e-mail dele consta no repositório (nem deve constar sem decisão dele) |
| Alternativa descartada | Inventar ou deduzir um e-mail a partir do histórico do git: seria publicar dado pessoal sem consentimento |
| Consequência | Nada bloqueia o desenvolvimento nem o preview em modo de teste. Ligar o envio real exige o valor da variável e a atualização da página (item do checklist em `docs/RUNBOOK.md`) |

O encarregado (art. 41) é o próprio dono enquanto não designar outra pessoa; para um serviço pequeno e sem tratamento de dado sensível isso é um ponto de decisão do dono, não bloqueio.

## Finalidade

Uma só: enviar, por e-mail ou WhatsApp, os concursos abertos que combinam com os filtros da assinatura, na frequência escolhida. O contato não é usado para outra finalidade, não é vendido e não é cedido para publicidade.

## Base legal

Consentimento (LGPD, art. 7º, I), dado por ato afirmativo: caixa de autorização desmarcada, com o texto da finalidade ao lado, mais **dupla confirmação**: nada é enviado antes de o titular abrir o link de confirmação (48 horas de validade). O texto é versionado (`CONSENT_TEXT_VERSION`, hoje `2026-01`); mudança de sentido muda a versão e exige nova autorização. O consentimento é guardado como data e versão do texto, sem IP.

WhatsApp: a política da Meta exige opt-in explícito do destinatário e modelo de mensagem aprovado para escrever fora da janela de 24 horas; a dupla confirmação cobre o opt-in, e a aprovação dos modelos é passo do dono (`docs/RUNBOOK.md`).

## Minimização: o que é e o que não é guardado

| Guardado | Por quê |
|---|---|
| Contato (e-mail ou número E.164), só enquanto a assinatura está pendente ou ativa | Necessário para enviar |
| Frequência e filtros | Necessário para escolher o conteúdo |
| Data do consentimento e versão do texto | Prova do consentimento |
| Ids dos editais já enviados (até 300) e janela do último envio | Não repetir mensagem |
| Hash irreversível (HMAC com segredo) do contato | Evitar duplicidade e não voltar a enviar a quem cancelou |
| Contadores de abuso ligados a um hash do endereço de rede | Limitar cadastros em massa |

| Não guardado | |
|---|---|
| Nome, endereço de rede em claro, IP junto do consentimento, agente do navegador | Não são necessários |
| Contato em logs técnicos | Nunca (teste vermelho e verde) |
| Contato depois de cancelar | Apagado na hora |

## Retenção (números do código)

| Dado | Prazo |
|---|---|
| Cadastro não confirmado e token de confirmação | Expiram em 48 horas; limpeza pelo TTL em até 72 horas (perfil) e 49 horas (token); o resumo agendado também apaga os vencidos |
| Assinatura ativa | Até o titular cancelar |
| Depois de cancelar | Contato apagado imediatamente; perfil sem contato por 30 dias, só para o segundo clique em cancelar responder certo |
| Supressão de quem cancelou | Só o hash, sem prazo, para não voltar a enviar; não permite ler o contato |
| Caixa de saída falsa do ambiente de teste | 7 dias |
| Contadores de abuso | Até 2 dias |

## Descadastro

Um toque, em toda mensagem (link de cancelar e link de gerenciar). E-mails levam o cabeçalho `List-Unsubscribe` e o cancelamento com um clique (RFC 8058). Cancelar apaga o contato e revoga o consentimento. Quem cancelou não volta a assinar pelo site com o mesmo contato; reativar é passo manual do dono, a pedido do titular.

## Direitos do titular (art. 18)

Confirmação do tratamento, acesso, correção, anonimização, bloqueio ou eliminação, portabilidade, informação sobre compartilhamento e revogação do consentimento. Como o titular exerce:

| Direito | Como |
|---|---|
| Acesso e confirmação | Página de gerenciamento (link em toda mensagem): mostra frequência, filtros e o contato mascarado |
| Correção | Mesma página: troca de contato (vale depois de confirmado) e dos filtros |
| Eliminação e revogação | Cancelar apaga o contato; pedido de apagar também o perfil e o hash vai ao canal de contato |
| Portabilidade | Pedido ao canal de contato; o dado é pequeno (contato, filtros, frequência, datas) e sai em JSON |
| Informação sobre compartilhamento | Esta seção e a página de privacidade |
| Reclamação | À ANPD, indicada na página de privacidade |

Prazo de resposta adotado para pedidos ao canal de contato: 15 dias (o prazo para a resposta completa da LGPD, art. 19, II). Os controles automáticos atendem acesso, correção, revogação e eliminação do contato na hora.

## Segurança

HTTPS em tudo e cadastro só do próprio site (mesma origem, `Origin` conferido); criptografia em repouso pela AWS (tabela DynamoDB); tokens de confirmação aleatórios guardados só como SHA-256; token de gerenciamento por HMAC com segredo no SSM e revogável; contato mascarado nas telas e ausente dos logs; IAM de menor privilégio (a API e o resumo só alcançam a tabela de assinantes, a role do pipeline não); limite de taxa; sem IP de consentimento. Detalhes e ameaças em `SECURITY.md`.

## Compartilhamento e operadores

| Operador | O que recebe | Situação |
|---|---|---|
| Amazon Web Services (hospedagem, DynamoDB, CloudFront, Lambda) | Todos os dados acima, em us-east-1 | Em uso no preview, com contatos fictícios |
| Amazon SES | Contato de e-mail e texto da mensagem | Não usado: envio desligado |
| WhatsApp Business Platform (Meta), direta ou por provedor | Número e texto da mensagem | Não usado: envio desligado |

Transferência internacional: os operadores estão fora do Brasil; a base é o consentimento específico (art. 33, VIII) e o texto da página de privacidade informa os operadores. Mensagens e dados nunca vão para publicidade.

## Incidente

Se houver suspeita de acesso indevido: (1) revogar tokens subindo `tokenVersion` e trocar o segredo de pepper no SSM, (2) conferir logs sem contato e a tabela, (3) comunicar a ANPD e os titulares afetados em prazo razoável (a referência de prazo da ANPD para essa comunicação não foi verificada aqui: confirmar com orientação jurídica), (4) registrar o que aconteceu e o que mudou. O dono decide a comunicação; este plano não substitui orientação jurídica.

## O que continua não verificado

Revisão por advogado, designação formal do encarregado, texto final de consentimento em contexto real, aprovação de modelos de WhatsApp pela Meta e a classificação da categoria da mensagem.
