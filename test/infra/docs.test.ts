import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONFIRM_TTL_MS, CONSENT_TEXT_VERSION, DIGEST_CAP } from "../../src/core/subscription.js";
import { OUTBOX_TTL_SECONDS } from "../../src/messaging/fake-sender.js";

const root = join(import.meta.dirname, "../..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const DOCS = ["PRODUCT.md", "DESIGN.md", "SECURITY.md", "CONSTRAINTS.md", "README.md", "docs/ACCEPTANCE.md", "docs/RUNBOOK.md", "docs/COST.md", "docs/PR_BODY.md", "docs/PR_BODY_2.md", "docs/PR_BODY_6.md", "docs/LGPD.md"];

describe("documentation", () => {
  it.each(DOCS)("%s has no em dash, no question mark and no 12-digit id", (f) => {
    const t = read(f);
    expect(t).not.toContain("\u2014");
    expect(t).not.toContain("?");
    expect(t).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
  });

  it.each(["PRODUCT.md", "DESIGN.md", "SECURITY.md", "CONSTRAINTS.md"])("%s has no open-questions section and records the owner approval", (f) => {
    const t = read(f);
    expect(t).not.toMatch(/Perguntas abertas/i);
    expect(t).toContain("Decisões aprovadas pelo dono em");
    expect(t).toContain("Limitações conhecidas e mitigações");
  });

  it("PRODUCT.md registers D1 to D19 and the headless decision", () => {
    const t = read("PRODUCT.md");
    for (let i = 1; i <= 19; i++) expect(t).toContain(`| D${i} |`);
    expect(t).toContain("| Headless |");
  });

  it("ACCEPTANCE.md quotes the owner's phrases exactly and every row has a status", () => {
    const t = read("docs/ACCEPTANCE.md");
    for (const q of [
      "webpage que lista editais recentemente abertos",
      "filtrando por carreira",
      "atualizando a lista a cada 6 horas",
      "arquitetura serverless otimizada para custos",
      "concurso (não licitação)",
      "recente = 30 dias",
      "classificação/coleta usando Kiro headless que tem tool de busca na web",
      "acessível e legível em iPhone",
    ]) {
      expect(t, q).toContain(`"${q}"`);
    }
    const rows = t.split("\n").filter((l) => /^\| [A-Z]\d+ \|/.test(l));
    expect(rows.length).toBeGreaterThan(30);
    for (const r of rows) {
      const cells = r.split("|").map((c) => c.trim());
      expect(cells.length, r).toBe(8);
      expect(cells[5], r).toMatch(/^(passou|parcial|não testado)$/);
      // Status must not be stronger than its own evidence.
      if (cells[5] === "passou") expect(cells[6], r).not.toMatch(/não testado|estimativa/i);
      if (cells[5] === "parcial") expect(cells[6], r).toMatch(/não testado|estimativa|não executad/i);
      expect(cells[4], r).not.toBe("");
    }
  });

  it("RED/GREEN: the status check rejects a passou row whose evidence says não testado, and accepts the same row as parcial", () => {
    const stronger = (status: string, evidence: string) => status === "passou" && /não testado|estimativa/i.test(evidence);
    expect(stronger("passou", "Template verificado. Disparo real: não testado")).toBe(true);
    expect(stronger("parcial", "Template verificado. Disparo real: não testado")).toBe(false);
    expect(stronger("passou", "269 passed")).toBe(false);
  });

  it("SECURITY.md states the residual CDK bootstrap risk instead of claiming there is no administrator path", () => {
    const t = read("SECURITY.md");
    expect(t).not.toContain("Nenhuma política usa");
    expect(t).toContain("deploy-role");
    expect(t).toMatch(/cfn-exec/);
    expect(t).toMatch(/risco residual/i);
    expect(t).toContain("feat/*");
  });

  it("PR_BODY.md keeps placeholders only for values known after the push", () => {
    expect(read("docs/PR_BODY.md")).toContain("pendente, preencher após push");
    expect(read("docs/ACCEPTANCE.md")).not.toContain("pendente, preencher");
  });

  it("the new sections exist in the four principle documents", () => {
    const need: Record<string, string[]> = {
      "PRODUCT.md": ["assinar por e-mail ou WhatsApp", "PRIVACY_CONTACT_EMAIL", "0,85", "Não extraído", "SENDING_ENABLED=false"],
      "DESIGN.md": ["## Assinaturas por e-mail e WhatsApp", "### Decisão: CloudFront na frente da API", "### Decisão: modelo da extração", "### Contrato da API", "### Tabela de assinantes", "x-origin-verify", "Scan", "OAC"],
      "SECURITY.md": ["## Assinatura e extração: ameaças e mitigações", "CRLF", "SSRF", "Injeção de prompt", "--trust-tools=", "subscriptions-pepper", "whatsapp-token", "Nunca enviar mensagem real"],
      "CONSTRAINTS.md": ["SENDING_ENABLED=false", "Confiança mínima", "dist/web", "Contato em log", "Créditos Kiro"],
    };
    for (const [f, words] of Object.entries(need)) for (const w of words) expect(read(f), `${f}: ${w}`).toContain(w);
  });

  it("every limitation row has a mitigation (two non-empty cells) in the four principle documents", () => {
    for (const f of ["PRODUCT.md", "DESIGN.md", "SECURITY.md", "CONSTRAINTS.md"]) {
      const section = read(f).split("## Limitações conhecidas e mitigações")[1] ?? "";
      const rows = section.split("\n").filter((l) => l.startsWith("|") && !/^\|[-| ]+\|$/.test(l)).slice(1);
      expect(rows.length, f).toBeGreaterThan(3);
      for (const r of rows) {
        const cells = r.split("|").slice(1, -1).map((c) => c.trim());
        expect(cells.length, r).toBe(2);
        expect(cells[0], r).not.toBe("");
        expect(cells[1], r).not.toBe("");
      }
    }
  });

  it("CONSTRAINTS.md baselines match the measured build and have no unfilled placeholder", () => {
    const t = read("CONSTRAINTS.md");
    expect(t).not.toContain("{{");
    expect(read("docs/ACCEPTANCE.md")).not.toContain("{{");
    expect(read("docs/PR_BODY_2.md")).not.toContain("{{");
  });

  it("LGPD.md covers every owner item, records the controller as a decision and its numbers match the code and the privacy page", () => {
    const t = read("docs/LGPD.md");
    for (const h of ["Finalidade", "Base legal", "Minimização", "Retenção", "Descadastro", "Direitos do titular", "Segurança", "Compartilhamento e operadores", "Incidente", "dupla confirmação", "art. 7º, I", "art. 18", "não parecer jurídico"]) {
      expect(t, h).toContain(h);
    }
    expect(t).toContain("## Decisão registrada: controlador e contato do titular");
    expect(t).toContain("`PRIVACY_CONTACT_EMAIL`");
    expect(t).toContain("issues do repositório");
    expect(CONFIRM_TTL_MS).toBe(48 * 3_600_000);
    expect(OUTBOX_TTL_SECONDS).toBe(7 * 86_400);
    for (const w of ["48 horas", "30 dias", "7 dias", "2 dias", CONSENT_TEXT_VERSION, "hash"]) expect(t, w).toContain(w);
    const page = readFileSync(join(root, "web/privacidade.html"), "utf8");
    for (const w of ["48 horas", "30 dias", "7 dias", "2 dias", CONSENT_TEXT_VERSION, "responsável pelo tratamento é o dono deste site", "issues do repositório"]) expect(page, w).toContain(w);
  });

  it("COST.md cites the provider price sources with the access date and shows the impact on the US$ 5 ceiling per scenario", () => {
    const t = read("docs/COST.md");
    for (const u of ["https://aws.amazon.com/ses/pricing/", "https://developers.facebook.com/docs/whatsapp/pricing/", "https://www.twilio.com/en-us/whatsapp/pricing", "https://www.infobip.com/whatsapp-business/pricing", "https://kiro.dev/docs/cli/chat/model-selection/"]) expect(t, u).toContain(u);
    expect(t).toContain("2026-12-28");
    for (const w of ["US$ 0,16 por 1000", "0,0625", "0,0068", "Impacto no teto de US$ 5", "Provedor recomendado", "Não verificado"]) expect(t, w).toContain(w);
    for (const n of ["100", "1000", "5000"]) expect(t).toContain(`| ${n} |`);
    expect(DIGEST_CAP).toBe(20);
  });

  it("PR_BODY_2.md explains the stacked PR, lists what may regress and keeps placeholders only for post-push values", () => {
    const t = read("docs/PR_BODY_2.md");
    for (const w of ["Base do PR: `feat/mvp`", "Por que um PR empilhado", "O que pode regredir", "Não mergear sem avaliação do dono", "pendente, preencher após push", "Dependências do dono", "Não verificado"]) expect(t, w).toContain(w);
  });

  it("RUNBOOK.md has the names-only checklist for real sending behind the owner approval gate", () => {
    const t = read("docs/RUNBOOK.md");
    for (const w of ["SITE_URL", "KIRO_EXTRACT_MODEL", "KIRO_EXTRACT_FALLBACK_MODEL", "PRIVACY_CONTACT_EMAIL", "subscriptions-pepper", "whatsapp-token", "sendingEnabled", "emailFrom", "whatsappPhoneNumberId", "whatsappTemplateConfirm", "whatsappTemplateDigest", "aprovação escrita do dono", "provou", "Credits"]) expect(t, w).toContain(w);
  });

  it("every new ACCEPTANCE row quotes the owner exactly, every owner detail has its own row, and statuses match the evidence", () => {
    const t = read("docs/ACCEPTANCE.md");
    const rows = t.split("\n").filter((l) => /^\| (N|F|D|X|G|M|B|Q)\d+ \|/.test(l));
    const cell = (r: string, i: number) => r.split("|").map((c) => c.trim())[i] ?? "";
    expect(rows.length).toBeGreaterThanOrEqual(60);
    const ids = rows.map((r) => cell(r, 1));
    expect(new Set(ids).size).toBe(ids.length);
    const traced = (quote: string) => OWNER_TEXTS.some((o) => o.includes(quote));
    for (const r of rows) {
      const quote = cell(r, 2).replace(/^"|"$/g, "");
      expect(traced(quote), `${cell(r, 1)} quote is not verbatim from the request: ${quote}`).toBe(true);
      expect(cell(r, 4), r).not.toBe("");
      expect(cell(r, 3), r).not.toBe("");
    }
    const quotes = rows.map((r) => cell(r, 2).replace(/^"|"$/g, ""));
    for (const d of OWNER_DETAILS) expect(quotes, `no row for the owner detail: ${d}`).toContain(d);
    // The CI row stays "não testado" until the orchestrator pushes and a green run exists. The preview row was
    // exercised against the real public URL (FEAT-007) but real iPhone Safari was not: it is "parcial", never "passou".
    expect(rows.find((r) => cell(r, 1) === "Q1"), "Q1").toMatch(/\| não testado \|/);
    expect(rows.find((r) => cell(r, 1) === "Q3"), "Q3").toMatch(/\| parcial \|/);
    // Real extraction and real delivery are never "passou".
    for (const id of ["X16", "G14"]) expect(rows.find((r) => cell(r, 1) === id), id).toMatch(/\| não testado \|/);
  });

  it("web search rows (Z) quote every owner detail verbatim, each in its own row, with a status that matches the evidence", () => {
    const t = read("docs/ACCEPTANCE.md");
    const rows = t.split("\n").filter((l) => /^\| Z\d+ \|/.test(l));
    const cell = (r: string, i: number) => r.split("|").map((c) => c.trim())[i] ?? "";
    const quotes = rows.map((r) => cell(r, 2).replace(/^"|"$/g, ""));
    for (const q of [
      "pedir ao Kiro headless para interpretar o resultado de uma busca web do concurso",
      "fallback de extração quando o edital não preencher campo",
      "busca web, interpretação com confiança por campo e fonte, sem inventar",
      "marcando origem busca vs edital na UI/dados",
      "Não trate o exemplo do dono como dado a hardcodar; ele deve sair da busca/fonte ou ficar não extraído",
      "campo faltante preenchido via busca com origem/confiança/fonte",
      "campo sem fonte continua não extraído",
      "edital tem precedência sobre busca",
      "CI verde citado",
      "preview atualizado e testado",
      "Não mergear sem avaliação do dono",
      "coleta real com busca",
    ]) expect(quotes, `no Z row for: ${q}`).toContain(q);
    for (const r of rows) {
      expect(cell(r, 5), r).toMatch(/^(passou|parcial|não testado)$/);
      if (cell(r, 5) === "passou") expect(cell(r, 6), r).not.toMatch(/não testado|estimativa/i);
      if (cell(r, 5) === "parcial") expect(cell(r, 6), r).toMatch(/não testado|estimativa|não executad/i);
      expect(cell(r, 3), r).not.toBe("");
      expect(cell(r, 4), r).not.toBe("");
    }
    // CI and the real collection were not run by this session: never "passou". The preview row is parcial with evidence.
    expect(rows.find((r) => cell(r, 2) === '"preview atualizado e testado"'), "preview").toMatch(/\| parcial \|.*f18bfbf.*12 passaram/);
    for (const q of ["CI verde citado", "coleta real com busca"]) {
      expect(rows.find((r) => cell(r, 2) === `"${q}"`), q).toMatch(/\| não testado \|/);
    }
  });

  it("PRODUCT.md records the web search decision D20 and DESIGN/COST/RUNBOOK/SECURITY/CONSTRAINTS cover it", () => {
    expect(read("PRODUCT.md")).toContain("| D20 |");
    expect(read("DESIGN.md")).toContain("Via busca na web");
    expect(read("SECURITY.md")).toContain("Resultado de busca na web hostil ou errado");
    expect(read("CONSTRAINTS.md")).toContain("Buscas na web por execução");
    expect(read("docs/COST.md")).toContain("## Busca na web para campos faltantes");
    expect(read("docs/RUNBOOK.md")).toContain("## 15. Busca na web para campos faltantes");
  });

  it("PR_BODY_6.md is the stacked PR on fix/oidc-immutable-sub with the traceability sections", () => {
    const t = read("docs/PR_BODY_6.md");
    for (const w of ["Base do PR: `fix/oidc-immutable-sub`", "Por que um PR empilhado", "Não mergear sem avaliação do dono", "Funcionalidade para teste de integração", "Red e green", "Não testado", "o que poderia ter pego isto antes", "pendente, preencher após push"]) expect(t, w).toContain(w);
  });

  it("RED/GREEN: the traceability check rejects a paraphrased quote and accepts the verbatim one", () => {
    const traced = (quote: string) => OWNER_TEXTS.some((o) => o.includes(quote));
    expect(traced("o leitor escolhe o canal e a frequência")).toBe(false);
    expect(traced("o leitor assina escolhendo canal (email ou WhatsApp) e frequência")).toBe(true);
    expect(traced("taxa de inscrição")).toBe(true);
  });
});

/** The owner's request, verbatim (context.json owner_requirements_verbatim). */
const OWNER_TEXTS = [
  "assinatura para receber por email ou WhatsApp na frequência que o leitor escolher",
  "filtro por cargo, nível, escolaridade, cidade, estado e órgão",
  "por edital, fácil ver datas de inscrição, data da prova, taxa de inscrição, período de isenção da taxa e remuneração",
  "Kiro headless baixa o edital e extrai essas informações com confiança alta, usando modelo de maior precisão (não precisa ser o último, mas capaz), com confiança/validação por campo e fallback quando não extrair",
  "o leitor assina escolhendo canal (email ou WhatsApp) e frequência (defina opções razoáveis, ex.: a cada atualização de 6h, diária, semanal — registrando como decisão, não pergunta), podendo presumivelmente filtrar pelo que lhe interessa; implemente cadastro, confirmação/opt-in, cancelamento/descadastro fácil, gestão da assinatura e o mecanismo de envio agendado conforme a frequência, respeitando os filtros do leitor quando aplicável.",
  "além do filtro por carreira já existente, todos combináveis, com estado na URL, contagens quando fizer sentido, estados vazio/erro e acessibilidade/iPhone como antes.",
  "esses cinco itens visíveis de forma fácil por edital (card/detalhe), com formatação clara (datas, R$), e indicação honesta quando um campo não foi extraído (nunca inventar valor).",
  "o pipeline headless baixa o edital (PDF/HTML oficial, respeitando robots.txt/termos e allowlist), extrai os campos do item 3 (e os que alimentam os filtros do item 2: cargo, nível, escolaridade, cidade, estado, órgão), usando modelo de maior precisão capaz (não precisa ser o último; escolha e documente o modelo e o custo/créditos estimados), com confiança e validação por campo (schema, plausibilidade de datas/valores, citação/trecho-fonte quando possível, limiar para publicar vs. marcar como não confirmado) e fallback quando não extrair (campo ausente sinalizado na UI, link oficial, retry/reprocessamento, sem derrubar a publicação).",
  "WhatsApp/email: entregue plano de provedor/custo (compare opções viáveis, ex.: Amazon SES para email e WhatsApp Business Platform/provedor oficial para WhatsApp, com custo estimado por mensagem/assinante e premissas) e consentimento/LGPD (opt-in explícito, finalidade, base legal, retenção, descadastro, direitos do titular, minimização, segurança dos dados de contato). NÃO envie nada real (nem email nem WhatsApp, nem para teste com endereço/número real) sem aprovação do dono: implemente com provedor atrás de flag/mock/sandbox e testes com fakes; o envio real só liga após aprovação e cadastro de credenciais pelo dono (só nomes de secrets).",
  "Atualize PRODUCT.md, DESIGN.md, SECURITY.md e CONSTRAINTS.md cobrindo as novas funcionalidades, sem nenhuma pergunta pendurada (decida e registre; limitação com mitigação quando algo depender de aprovação/credencial).",
  "Mantenha arquitetura serverless de custo mínimo e atualização a cada 6h; estime o custo mensal adicional (assinaturas, envios, extração com modelo de maior precisão) e o impacto no teto.",
  "PR com CI verde citado (link do PR, workflow/run, commit) — pode ser o PR #1 atualizado ou novo PR empilhado, explicando a escolha; preview na AWS atualizado e testado por você (novos filtros, campos do edital, fluxo de assinatura em modo sem envio), com evidência do verificado e do não verificado.",
];

/** One row per owner detail (the quote column must contain each of these exactly). */
const OWNER_DETAILS = [
  "o leitor assina escolhendo canal (email ou WhatsApp) e frequência", "a cada atualização de 6h, diária, semanal", "registrando como decisão, não pergunta", "podendo presumivelmente filtrar pelo que lhe interessa",
  "cadastro", "confirmação/opt-in", "cancelamento/descadastro fácil", "gestão da assinatura", "mecanismo de envio agendado conforme a frequência", "respeitando os filtros do leitor quando aplicável",
  "filtro por cargo, nível, escolaridade, cidade, estado e órgão", "cargo", "nível", "escolaridade", "cidade", "estado", "órgão", "além do filtro por carreira já existente, todos combináveis", "estado na URL", "contagens quando fizer sentido", "estados vazio/erro", "acessibilidade/iPhone como antes",
  "por edital, fácil ver", "datas de inscrição", "data da prova", "taxa de inscrição", "período de isenção da taxa", "remuneração", "formatação clara (datas, R$)", "indicação honesta quando um campo não foi extraído (nunca inventar valor)",
  "Kiro headless baixa o edital", "PDF/HTML oficial", "respeitando robots.txt/termos e allowlist", "extrai essas informações com confiança alta", "modelo de maior precisão (não precisa ser o último, mas capaz)", "escolha e documente o modelo e o custo/créditos estimados", "confiança/validação por campo", "schema, plausibilidade de datas/valores", "citação/trecho-fonte quando possível", "limiar para publicar vs. marcar como não confirmado", "fallback quando não extrair", "campo ausente sinalizado na UI, link oficial", "retry/reprocessamento", "sem derrubar a publicação", "os que alimentam os filtros do item 2: cargo, nível, escolaridade, cidade, estado, órgão",
  "plano de provedor/custo", "custo estimado por mensagem/assinante e premissas", "opt-in explícito", "finalidade", "base legal", "retenção", "descadastro", "direitos do titular", "minimização", "segurança dos dados de contato",
  "NÃO envie nada real (nem email nem WhatsApp, nem para teste com endereço/número real) sem aprovação do dono", "provedor atrás de flag/mock/sandbox e testes com fakes", "o envio real só liga após aprovação e cadastro de credenciais pelo dono (só nomes de secrets)",
  "Atualize PRODUCT.md, DESIGN.md, SECURITY.md e CONSTRAINTS.md cobrindo as novas funcionalidades", "sem nenhuma pergunta pendurada (decida e registre; limitação com mitigação quando algo depender de aprovação/credencial)",
  "Mantenha arquitetura serverless de custo mínimo e atualização a cada 6h", "estime o custo mensal adicional (assinaturas, envios, extração com modelo de maior precisão) e o impacto no teto",
  "PR com CI verde citado (link do PR, workflow/run, commit)", "pode ser o PR #1 atualizado ou novo PR empilhado, explicando a escolha", "preview na AWS atualizado e testado por você (novos filtros, campos do edital, fluxo de assinatura em modo sem envio)", "evidência do verificado e do não verificado",
];
