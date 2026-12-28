import type { z } from "zod";
import type { Filters } from "../src/core/filters.js";
import { UFS } from "../src/core/schema.js";
import type { manageResponseSchema, outboxResponseSchema, statusResponseSchema } from "../src/core/subscription-api.js";
import { CANAIS, CONSENT_TEXT_VERSION, maskContact, type Canal, type Frequencia } from "../src/core/subscription.js";
import { NIVEL_OPTIONS, EMPTY_FILTERS, textFilter } from "./filters.js";
import {
  CANAL_ROTULO,
  CONSENT_TEXT,
  FREQUENCIA_OPCOES,
  checkContact,
  frequenciaRotulo,
  mensagemErro,
  resumoFiltros,
  semFiltros,
  type Api,
  type ApiResult,
  type ManageChange,
  type Route,
} from "./assinatura.js";
import { el, type Child } from "./dom.js";

type Status = z.infer<typeof statusResponseSchema>;
type Manage = z.infer<typeof manageResponseSchema>;
type Outbox = z.infer<typeof outboxResponseSchema>;
type Subscription = Manage["subscription"];

export interface ViewDeps {
  api: Api;
  /** Filters of the site at the moment the reader asks (the list page state). */
  getFilters: () => Filters;
  carreiras: { id: string; nome: string }[];
}

type Failure = Exclude<ApiResult<unknown>["kind"], "ok">;

let uid = 0;
const nextId = (p: string) => `${p}-${++uid}`;

/**
 * The subscription screens, rendered into `root`. Tokens live only in this closure (memory): the address bar
 * never keeps them, nothing is written to storage and nothing is logged.
 */
export function createSubscriptionViews(root: HTMLElement, deps: ViewDeps) {
  const { api } = deps;
  const carreiraNome = (id: string) => deps.carreiras.find((c) => c.id === id)?.nome ?? id;
  let gen = 0;
  let status: Status | null = null;
  const tokens: Partial<Record<"confirmar" | "gerenciar" | "cancelar", string>> = {};
  const cancelled = new Set<string>();

  // ---------- shared pieces ----------

  const stale = (g: number) => g !== gen;

  function mount(heading: HTMLElement, ...rest: Child[]): void {
    root.replaceChildren(el("a", { class: "btn btn-quiet back", href: "#" }, "Voltar aos concursos"), heading, ...rest);
    heading.focus();
  }

  const h2 = (text: string) => el("h2", { class: "view-title", tabindex: "-1" }, text);

  function sandboxNotice(): HTMLElement | string {
    if (!status?.sandbox) return "";
    return el("p", { class: "notice-box sample sandbox-aviso", id: "sandbox-aviso", role: "note" }, el("strong", {}, "Modo de teste:"), " nenhuma mensagem real é enviada");
  }

  function failure(kind: Failure, retry?: () => void): HTMLElement {
    const m = mensagemErro(kind);
    const box = el("div", { class: "notice-box error", role: "alert" }, el("h3", {}, m.titulo), el("p", {}, m.texto));
    if (retry && m.retry) {
      const b = el("button", { type: "button", class: "btn btn-primary" }, "Tentar novamente");
      b.addEventListener("click", retry);
      box.append(b);
    }
    return box;
  }

  function linkBtn(href: string, text: string, primary = false): HTMLAnchorElement {
    return el("a", { class: primary ? "btn btn-primary" : "btn btn-quiet", href }, text);
  }

  /** Status is read once per page load and decides what the screens show (sandbox notice, closed signup). */
  async function loadStatus(): Promise<ApiResult<Status>> {
    if (status) return { kind: "ok", data: status };
    const r = await api.status();
    if (r.kind === "ok") status = r.data;
    return r;
  }

  function closedView(kind: Failure): void {
    const m = mensagemErro(kind === "fechado" ? "fechado" : kind);
    mount(h2(m.titulo), el("div", { class: "notice-box", role: "status" }, el("p", {}, kind === "fechado" || kind === "indisponivel" ? "O cadastro por e-mail e WhatsApp está desligado neste ambiente. Nenhum dado foi guardado e nenhuma mensagem é enviada." : m.texto)));
  }

  function chip(label: string, pressed: boolean, onToggle: (next: boolean) => void): HTMLButtonElement {
    const b = el("button", { type: "button", class: "chip", "aria-pressed": String(pressed) }, el("span", { class: "chip-l" }, label));
    b.addEventListener("click", () => {
      const next = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", String(next));
      onToggle(next);
    });
    return b;
  }

  function radios(name: string, legend: string, options: { value: string; label: string }[], checked: string, onChange?: (v: string) => void, segmented = false): HTMLFieldSetElement {
    const set = el("fieldset", { class: segmented ? "choice segmented" : "choice" }, el("legend", {}, legend));
    const wrap = el("div", { class: segmented ? "seg" : "stack" });
    for (const o of options) {
      const id = nextId(name);
      const input = el("input", { type: "radio", name, id, value: o.value });
      input.checked = o.value === checked;
      input.addEventListener("change", () => onChange?.(o.value));
      wrap.append(el("div", { class: "opt" }, input, el("label", { for: id }, o.label)));
    }
    set.append(wrap);
    return set;
  }

  function selected(set: HTMLElement, name: string): string {
    return (set.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? "") as string;
  }

  function filtersList(f: Filters): HTMLElement {
    const lines = resumoFiltros(f, carreiraNome);
    return el("ul", { class: "resumo" }, ...(lines.length ? lines : ["Todos os concursos novos"]).map((l) => el("li", {}, l)));
  }

  async function renderOutbox(into: HTMLElement, manageToken: string, g: number): Promise<void> {
    into.replaceChildren(el("p", { class: "loading" }, "Carregando caixa de saída de teste"));
    const r = await api.outbox(manageToken);
    if (stale(g)) return;
    if (r.kind !== "ok") {
      into.replaceChildren(failure(r.kind, () => void renderOutbox(into, manageToken, g)));
      return;
    }
    into.replaceChildren(outboxList(r.data));
  }

  function outboxList(data: Outbox): HTMLElement {
    if (data.messages.length === 0) return el("p", {}, "Nenhuma mensagem de teste ainda.");
    return el(
      "ul",
      { class: "outbox" },
      ...data.messages.map((m) =>
        el(
          "li",
          { class: "msg" },
          el("p", { class: "msg-head" }, el("strong", {}, m.kind === "confirmacao" ? "Confirmação" : "Resumo"), ` para ${m.toMasked}, ${CANAL_ROTULO[m.channel]}`),
          ...(m.subject ? [el("p", {}, `Assunto: ${m.subject}`)] : []),
          el("pre", { class: "msg-text" }, m.text),
        ),
      ),
    );
  }

  function sandboxBlock(confirmToken: string | undefined, manageToken: string | undefined, g: number): HTMLElement | string {
    if (!status?.sandbox) return "";
    const box = el("section", { class: "sandbox-bloco", id: "sandbox-bloco", "aria-labelledby": "sandbox-bloco-t" }, el("h3", { id: "sandbox-bloco-t" }, "Teste: link de confirmação"));
    if (confirmToken) {
      box.append(el("p", {}, "Em produção este link vai na mensagem. Aqui ele aparece na tela."), linkBtn(`#/assinatura/confirmar/${encodeURIComponent(confirmToken)}`, "Abrir link de confirmação", true));
    } else {
      box.append(el("p", {}, "Nenhum link novo foi gerado: este contato já tem cadastro."));
    }
    if (manageToken) {
      const out = el("div", { id: "outbox" });
      box.append(el("h3", { id: "outbox-t" }, "Caixa de saída de teste"), out);
      void renderOutbox(out, manageToken, g);
    }
    return box;
  }

  // ---------- subscribe ----------

  async function subscribeView(g: number): Promise<void> {
    mount(h2("Receber concursos"), el("p", { class: "loading", role: "status" }, "Carregando"));
    const st = await loadStatus();
    if (stale(g)) return;
    if (st.kind !== "ok") {
      if (st.kind === "fechado" || st.kind === "indisponivel") closedView(st.kind);
      else mount(h2("Receber concursos"), failure(st.kind, () => void subscribeView(gen)));
      return;
    }
    if (!st.data.sandbox && !st.data.sendingEnabled) {
      closedView("fechado");
      return;
    }
    renderSubscribeForm(g);
  }

  function renderSubscribeForm(g: number): void {
    const siteFilters = deps.getFilters();
    const hasFilters = !semFiltros(siteFilters);
    let channel: Canal = "email";
    let busy = false;

    const title = h2("Receber concursos por e-mail ou WhatsApp");
    const form = el("form", { class: "sub-form", novalidate: "", id: "sub-form" });

    const channelSet = radios(
      "canal",
      "Canal",
      CANAIS.map((c) => ({ value: c, label: CANAL_ROTULO[c] })),
      channel,
      (v) => {
        channel = v as Canal;
        applyChannel();
        contact.value = "";
        clearContactError();
      },
      true,
    );

    const contactId = nextId("contato");
    const hintId = nextId("dica");
    const errId = nextId("erro");
    const contactLabel = el("label", { for: contactId }, "E-mail");
    const contact = el("input", { id: contactId, name: "contato", maxlength: "60", "aria-describedby": hintId });
    const hint = el("p", { class: "hint", id: hintId });
    const contactErr = el("p", { class: "field-error", id: errId, role: "alert" });
    const contactField = el("div", { class: "field" }, contactLabel, contact, hint, contactErr);

    function applyChannel(): void {
      if (channel === "email") {
        contactLabel.textContent = "E-mail";
        contact.setAttribute("type", "email");
        contact.setAttribute("inputmode", "email");
        contact.setAttribute("autocomplete", "email");
        contact.setAttribute("autocapitalize", "none");
        contact.setAttribute("spellcheck", "false");
        hint.textContent = "Enviamos um link para você confirmar";
      } else {
        contactLabel.textContent = "WhatsApp, com DDD";
        contact.setAttribute("type", "tel");
        contact.setAttribute("inputmode", "tel");
        contact.setAttribute("autocomplete", "tel");
        contact.removeAttribute("autocapitalize");
        contact.removeAttribute("spellcheck");
        hint.textContent = "Exemplo: +55 11 91234-5678. Enviamos um link para você confirmar";
      }
    }
    function clearContactError(): void {
      contactErr.textContent = "";
      contact.removeAttribute("aria-invalid");
      contact.setAttribute("aria-describedby", hintId);
    }
    applyChannel();
    contact.addEventListener("input", () => {
      if (contactErr.textContent) clearContactError();
    });

    const freqSet = radios("frequencia", "Frequência", FREQUENCIA_OPCOES.map((o) => ({ value: o.id, label: o.rotulo })), "diaria");

    const useId = nextId("usar");
    const use = el("input", { type: "checkbox", id: useId });
    use.checked = hasFilters;
    const filtersBox = el("fieldset", { class: "choice" }, el("legend", {}, "Filtros"));
    const summary = el("div", { class: "summary", id: "filtros-resumo", "aria-live": "polite" });
    function renderSummary(): void {
      summary.replaceChildren(
        use.checked
          ? el("div", {}, el("p", { class: "hint" }, "Você recebe só os concursos que combinam com:"), filtersList(siteFilters))
          : el("p", { class: "hint" }, "Sem filtros: você recebe todos os concursos novos"),
      );
    }
    use.addEventListener("change", renderSummary);
    renderSummary();
    filtersBox.append(
      el("div", { class: "opt check" }, use, el("label", { for: useId }, "Usar os filtros atuais")),
      summary,
      ...(hasFilters ? [] : [el("p", { class: "hint" }, "Para filtrar, escolha os filtros na lista e volte aqui")]),
    );

    const consentId = nextId("consentimento");
    const consent = el("input", { type: "checkbox", id: consentId, "aria-describedby": "consent-text" });
    const privacy = el("a", { class: "line-link", href: "privacidade.html", target: "_blank", rel: "noopener noreferrer" }, "Política de privacidade", el("span", { class: "sr" }, " (abre em nova aba)"));
    const consentBox = el(
      "div",
      { class: "consent" },
      el("div", { class: "opt check" }, consent, el("label", { for: consentId }, "Concordo")),
      el("p", { id: "consent-text" }, CONSENT_TEXT),
      el("p", {}, privacy),
    );

    const submit = el("button", { type: "submit", class: "btn btn-primary", disabled: "", "aria-describedby": "submit-dica" }, "Receber concursos");
    const submitHint = el("p", { class: "hint", id: "submit-dica" }, "Marque a autorização para continuar");
    const live = el("div", { class: "form-status", id: "sub-status", role: "status" });
    const errBox = el("div", { id: "sub-erro" });
    consent.addEventListener("change", () => {
      submit.toggleAttribute("disabled", !consent.checked);
      submitHint.hidden = consent.checked;
    });

    form.append(channelSet, contactField, freqSet, filtersBox, consentBox, el("div", { class: "form-actions" }, submit, submitHint), live, errBox);

    async function send(): Promise<void> {
      if (busy) return;
      errBox.replaceChildren();
      const check = checkContact(channel, contact.value);
      if (!check.ok) {
        contactErr.textContent = check.message;
        contact.setAttribute("aria-invalid", "true");
        contact.setAttribute("aria-describedby", `${errId} ${hintId}`);
        contact.focus();
        return;
      }
      if (!consent.checked) return;
      busy = true;
      submit.setAttribute("disabled", "");
      live.textContent = "Enviando";
      const f: Filters = use.checked ? siteFilters : { ...EMPTY_FILTERS, carreiras: [], niveis: [] };
      const r = await api.subscribe({ channel, contact: check.value, frequency: selected(freqSet, "frequencia") as Frequencia, filters: f, consentTextVersion: CONSENT_TEXT_VERSION });
      busy = false;
      if (stale(g)) return;
      live.textContent = "";
      if (r.kind === "ok") {
        renderSubscribed(g, channel, check.value, r.data.confirmToken, r.data.manageToken);
        return;
      }
      if (r.kind === "fechado" || r.kind === "indisponivel") {
        closedView(r.kind);
        return;
      }
      submit.toggleAttribute("disabled", !consent.checked);
      errBox.replaceChildren(failure(r.kind, () => void send()));
    }
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void send();
    });

    mount(title, sandboxNotice(), el("p", { class: "lead" }, "Escolha como e quando receber. Nada é enviado antes de você confirmar."), form);
  }

  function renderSubscribed(g: number, channel: Canal, contact: string, confirmToken: string | undefined, manageToken: string | undefined): void {
    const title = h2("Falta confirmar: enviamos um link");
    mount(
      title,
      sandboxNotice(),
      el(
        "div",
        { class: "notice-box", role: "status", id: "sub-ok" },
        el("p", {}, `Enviamos um link de confirmação para ${maskContact(contact)} (${CANAL_ROTULO[channel]}). Abra o link em até 48 horas. Sem confirmar, nada é enviado e o cadastro expira.`),
      ),
      sandboxBlock(confirmToken, manageToken, g),
    );
  }

  // ---------- confirm ----------

  async function confirmView(g: number): Promise<void> {
    const token = tokens.confirmar;
    const st = await loadStatus();
    if (stale(g)) return;
    const notice = st.kind === "ok" ? sandboxNotice() : "";
    if (!token) {
      mount(h2("Link de confirmação sem chave"), notice, el("div", { class: "notice-box" }, el("p", {}, "Abra o link da mensagem de novo. Se ele venceu, assine outra vez.")), linkBtn("#/assinar", "Assinar de novo", true));
      return;
    }
    mount(h2("Confirmando a assinatura"), notice, el("p", { class: "loading", role: "status" }, "Confirmando"));
    const r = await api.confirm(token);
    if (stale(g)) return;
    if (r.kind === "ok") {
      delete tokens.confirmar;
      tokens.gerenciar = r.data.manageToken;
      mount(
        h2("Assinatura confirmada"),
        sandboxNotice(),
        el("div", { class: "notice-box", role: "status", id: "confirmado" }, el("p", {}, "Pronto. Você vai receber os concursos na frequência escolhida. Cada mensagem traz o link para mudar ou cancelar.")),
        linkBtn("#/assinatura/gerenciar", "Gerenciar assinatura", true),
      );
      return;
    }
    if (r.kind === "token") {
      delete tokens.confirmar;
      mount(h2("Link vencido ou inválido"), sandboxNotice(), el("div", { class: "notice-box error", role: "alert" }, el("p", {}, "Este link já foi usado ou passou de 48 horas.")), linkBtn("#/assinar", "Assinar de novo", true));
      return;
    }
    mount(h2("Não foi possível confirmar"), sandboxNotice(), failure(r.kind, () => void confirmView(gen)));
  }

  // ---------- manage ----------

  async function manageView(g: number): Promise<void> {
    const token = tokens.gerenciar;
    const st = await loadStatus();
    if (stale(g)) return;
    if (!token) {
      mount(h2("Gerenciar assinatura"), sandboxNotice(), el("div", { class: "notice-box" }, el("p", {}, "Abra o link de gerenciar que vai em cada mensagem. Por segurança, o endereço desta página não guarda a chave.")), linkBtn("#/assinar", "Assinar de novo"));
      return;
    }
    mount(h2("Sua assinatura"), st.kind === "ok" ? sandboxNotice() : "", el("p", { class: "loading", role: "status" }, "Carregando"));
    const r = await api.manage(token);
    if (stale(g)) return;
    if (r.kind === "ok") {
      renderManage(g, token, r.data);
      return;
    }
    if (r.kind === "token") {
      delete tokens.gerenciar;
      mount(h2("Link vencido ou inválido"), sandboxNotice(), el("div", { class: "notice-box error", role: "alert" }, el("p", {}, "Este link foi trocado ou a assinatura não existe mais.")), linkBtn("#/assinar", "Assinar de novo"));
      return;
    }
    mount(h2("Sua assinatura"), sandboxNotice(), failure(r.kind, () => void manageView(gen)));
  }

  function summaryRow(label: string, value: Child): HTMLElement {
    return el("div", { class: "campo" }, el("dt", {}, label), el("dd", {}, value));
  }

  function renderManage(g: number, token: string, data: Manage, notes: Child[] = []): void {
    const sub = data.subscription;
    const title = h2(sub.status === "cancelado" ? "Assinatura cancelada" : "Sua assinatura");
    const situacao = sub.status === "ativo" ? "Ativa" : sub.status === "pendente" ? "Falta confirmar" : "Cancelada";
    const dl = el("dl", { class: "campos manage-dl" }, summaryRow("Situação", situacao));
    if (sub.channel) dl.append(summaryRow("Canal", CANAL_ROTULO[sub.channel]));
    if (sub.contactMasked) dl.append(summaryRow("Contato", sub.contactMasked));
    dl.append(summaryRow("Frequência", frequenciaRotulo(sub.frequency)), summaryRow("Filtros", filtersList(sub.filters)));
    if (sub.pending) dl.append(summaryRow("Novo contato", `${CANAL_ROTULO[sub.pending.channel]}, ${sub.pending.contactMasked} (falta confirmar)`));

    const parts: Child[] = [sandboxNotice(), ...notes, el("div", { class: "notice-box plain" }, dl)];

    if (data.sandbox || status?.sandbox) {
      if (data.confirmToken) parts.push(sandboxBlock(data.confirmToken, undefined, g));
    }

    if (sub.status === "cancelado") {
      parts.push(el("p", {}, "Você não recebe mais mensagens neste contato. Ele não pode ser cadastrado de novo pelo site; para voltar a receber, use outro contato."), linkBtn("#/assinar", "Assinar com outro contato"));
    } else {
      if (sub.status === "ativo") parts.push(editForm(g, token, sub));
      if (sub.status === "pendente") parts.push(resendBlock(g, token));
      if (sub.status === "ativo") parts.push(contactForm(g, token));
      parts.push(cancelBlock(g, token));
    }
    if (status?.sandbox && sub.status !== "cancelado") {
      const out = el("div", { id: "outbox" });
      parts.push(el("section", { class: "sandbox-bloco", "aria-labelledby": "outbox-t" }, el("h3", { id: "outbox-t" }, "Caixa de saída de teste"), out));
      void renderOutbox(out, token, g);
    }
    mount(title, ...parts);
  }

  async function applyChange(g: number, token: string, change: ManageChange, ok: string, live: HTMLElement, errBox: HTMLElement, disable: HTMLButtonElement): Promise<void> {
    errBox.replaceChildren();
    disable.setAttribute("disabled", "");
    live.textContent = "Salvando";
    const r = await api.update(token, change);
    if (stale(g)) return;
    disable.removeAttribute("disabled");
    live.textContent = "";
    if (r.kind === "ok") {
      renderManage(g, token, r.data, [el("p", { class: "notice-box ok", role: "status", id: "salvo" }, ok)]);
      return;
    }
    if (r.kind === "token") {
      delete tokens.gerenciar;
      mount(h2("Link vencido ou inválido"), el("div", { class: "notice-box error", role: "alert" }, el("p", {}, "Este link foi trocado ou a assinatura não existe mais.")), linkBtn("#/assinar", "Assinar de novo"));
      return;
    }
    errBox.replaceChildren(failure(r.kind, () => void applyChange(g, token, change, ok, live, errBox, disable)));
  }

  function editForm(g: number, token: string, sub: Subscription): HTMLElement {
    let filters: Filters = { ...sub.filters, carreiras: [...sub.filters.carreiras], niveis: [...sub.filters.niveis] };
    const form = el("form", { class: "sub-form", id: "editar", novalidate: "", "aria-labelledby": "editar-t" }, el("h3", { id: "editar-t" }, "Mudar frequência e filtros"));
    const freqSet = radios("frequencia-edit", "Frequência", FREQUENCIA_OPCOES.map((o) => ({ value: o.id, label: o.rotulo })), sub.frequency);

    const carreiraChips = el("div", { class: "chips" });
    const nivelChips = el("div", { class: "chips" });
    const uf = el("select", { id: nextId("uf") }, el("option", { value: "" }, "Todos"), ...UFS.map((u) => el("option", { value: u }, u)));
    const esfera = el("select", { id: nextId("esfera") }, el("option", { value: "" }, "Todas"), el("option", { value: "federal" }, "Federal"), el("option", { value: "estadual" }, "Estadual"), el("option", { value: "municipal" }, "Municipal"));
    const cargo = el("input", { id: nextId("cargo"), type: "search", maxlength: "120", autocomplete: "off", autocapitalize: "none", enterkeyhint: "done" });
    const kept = el("p", { class: "hint", id: "filtros-mantidos" });

    const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
    function paint(): void {
      carreiraChips.replaceChildren(...deps.carreiras.map((c) => chip(c.nome, filters.carreiras.includes(c.id), (on) => (filters = { ...filters, carreiras: toggle(filters.carreiras, c.id, on) }))));
      nivelChips.replaceChildren(...NIVEL_OPTIONS.map((n) => chip(n.nome, filters.niveis.includes(n.id), (on) => (filters = { ...filters, niveis: toggle(filters.niveis, n.id, on) }))));
      uf.value = filters.uf;
      esfera.value = filters.esfera;
      if (document.activeElement !== cargo) cargo.value = filters.cargo;
      const extra = [filters.cidade && `cidade ${filters.cidade}`, filters.orgao && `órgão ${filters.orgao}`, filters.escolaridade && `escolaridade ${filters.escolaridade}`].filter(Boolean);
      kept.textContent = extra.length ? `Também valem: ${extra.join(", ")}. Para trocar, use os filtros do site.` : "";
    }
    paint();
    uf.addEventListener("change", () => (filters = { ...filters, uf: uf.value }));
    esfera.addEventListener("change", () => (filters = { ...filters, esfera: esfera.value }));
    cargo.addEventListener("input", () => (filters = { ...filters, cargo: textFilter(cargo.value) }));

    const field = (label: string, control: HTMLElement) => el("div", { class: "field" }, el("label", { for: control.id }, label), control);
    const useSite = el("button", { type: "button", class: "btn btn-quiet", id: "usar-filtros-site" }, "Usar os filtros atuais do site");
    useSite.addEventListener("click", () => {
      const f = deps.getFilters();
      filters = { ...f, carreiras: [...f.carreiras], niveis: [...f.niveis] };
      paint();
      live.textContent = "Filtros do site copiados. Salve para aplicar";
    });
    const save = el("button", { type: "submit", class: "btn btn-primary", id: "salvar" }, "Salvar alterações");
    const live = el("div", { class: "form-status", role: "status" });
    const errBox = el("div", {});
    form.append(
      freqSet,
      el("fieldset", { class: "choice" }, el("legend", {}, "Carreira"), carreiraChips),
      el("fieldset", { class: "choice" }, el("legend", {}, "Nível"), nivelChips),
      el("div", { class: "selects" }, field("Estado", uf), field("Esfera", esfera), el("div", { class: "field wide" }, el("label", { for: cargo.id }, "Cargo"), cargo)),
      kept,
      useSite,
      el("div", { class: "form-actions" }, save),
      live,
      errBox,
    );
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void applyChange(g, token, { frequency: selected(freqSet, "frequencia-edit") as Frequencia, filters }, "Alterações salvas", live, errBox, save);
    });
    return el("section", { class: "bloco" }, form);
  }

  function contactForm(g: number, token: string): HTMLElement {
    let channel: Canal = "email";
    const form = el("form", { class: "sub-form", id: "trocar-contato", novalidate: "" });
    const contactId = nextId("novo-contato");
    const label = el("label", { for: contactId }, "Novo e-mail");
    const input = el("input", { id: contactId, maxlength: "60", type: "email", inputmode: "email", autocomplete: "email", autocapitalize: "none", spellcheck: "false" });
    const err = el("p", { class: "field-error", role: "alert" });
    const hint = el("p", { class: "hint" }, "Enviamos um link para o novo contato. O atual continua valendo até você confirmar");
    const seg = radios("canal-novo", "Canal", CANAIS.map((c) => ({ value: c, label: CANAL_ROTULO[c] })), channel, (v) => {
      channel = v as Canal;
      label.textContent = channel === "email" ? "Novo e-mail" : "Novo WhatsApp, com DDD";
      input.setAttribute("type", channel === "email" ? "email" : "tel");
      input.setAttribute("inputmode", channel === "email" ? "email" : "tel");
      input.setAttribute("autocomplete", channel === "email" ? "email" : "tel");
      input.value = "";
      err.textContent = "";
    }, true);
    const go = el("button", { type: "submit", class: "btn btn-quiet" }, "Trocar contato");
    const live = el("div", { class: "form-status", role: "status" });
    const errBox = el("div", {});
    form.append(seg, el("div", { class: "field" }, label, input, hint, err), el("div", { class: "form-actions" }, go), live, errBox);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const c = checkContact(channel, input.value);
      if (!c.ok) {
        err.textContent = c.message;
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      err.textContent = "";
      void applyChange(g, token, { channel, contact: c.value }, "Enviamos um link para o novo contato. O atual continua valendo até a confirmação", live, errBox, go);
    });
    const details = el("details", { class: "bloco-details" }, el("summary", {}, "Trocar contato"), form);
    return details;
  }

  function resendBlock(g: number, token: string): HTMLElement {
    const b = el("button", { type: "button", class: "btn btn-quiet", id: "reenviar" }, "Reenviar link de confirmação");
    const live = el("div", { class: "form-status", role: "status" });
    const errBox = el("div", {});
    b.addEventListener("click", () => void applyChange(g, token, { resendConfirmation: true }, "Pedido feito: o link de confirmação sai de novo, no máximo 3 vezes por dia", live, errBox, b));
    return el("section", { class: "bloco" }, el("p", {}, "Esta assinatura ainda não foi confirmada. Abra o link que enviamos ou peça outro."), b, live, errBox);
  }

  function cancelBlock(g: number, token: string): HTMLElement {
    const box = el("section", { class: "bloco cancelar-bloco" });
    const start = el("button", { type: "button", class: "btn btn-quiet", id: "cancelar-assinatura" }, "Cancelar assinatura");
    box.append(start);
    start.addEventListener("click", () => {
      const heading = el("h3", { tabindex: "-1", id: "cancelar-confirma" }, "Cancelar a assinatura?");
      const yes = el("button", { type: "button", class: "btn btn-primary", id: "cancelar-sim" }, "Sim, cancelar");
      const no = el("button", { type: "button", class: "btn btn-quiet", id: "cancelar-nao" }, "Manter assinatura");
      const errBox = el("div", { role: "status" });
      box.replaceChildren(heading, el("p", {}, "Você deixa de receber mensagens e o contato é apagado."), el("div", { class: "form-actions two" }, yes, no), errBox);
      heading.focus();
      no.addEventListener("click", () => {
        box.replaceChildren(start);
        start.focus();
      });
      yes.addEventListener("click", () => void doCancel(g, token, errBox, yes));
    });
    return box;
  }

  async function doCancel(g: number, token: string, errBox: HTMLElement, btn: HTMLButtonElement): Promise<void> {
    btn.setAttribute("disabled", "");
    errBox.textContent = "Cancelando";
    const r = await api.unsubscribe(token);
    if (stale(g)) return;
    if (r.kind === "ok") {
      const again = cancelled.has(token);
      cancelled.add(token);
      renderCancelled(again);
      return;
    }
    btn.removeAttribute("disabled");
    errBox.replaceChildren(failure(r.kind, () => void doCancel(g, token, errBox, btn)));
  }

  function renderCancelled(already: boolean): void {
    mount(
      h2(already ? "Já cancelada" : "Assinatura cancelada"),
      sandboxNotice(),
      el(
        "div",
        { class: "notice-box", role: "status", id: "cancelada" },
        el("p", {}, already ? "Esta assinatura já estava cancelada. Nada mais será enviado." : "Pronto. Você não recebe mais mensagens e o contato foi apagado."),
        el("p", {}, "Este contato não pode ser cadastrado de novo pelo site. Para voltar a receber, use outro contato."),
      ),
      linkBtn("#", "Ver concursos", true),
    );
  }

  // ---------- unsubscribe link ----------

  async function cancelView(g: number): Promise<void> {
    const token = tokens.cancelar;
    const st = await loadStatus();
    if (stale(g)) return;
    if (!token) {
      mount(h2("Cancelar assinatura"), sandboxNotice(), el("div", { class: "notice-box" }, el("p", {}, "Abra o link de cancelar que vai em cada mensagem. Por segurança, o endereço desta página não guarda a chave.")), linkBtn("#", "Ver concursos"));
      return;
    }
    const notice = st.kind === "ok" ? sandboxNotice() : "";
    mount(h2("Cancelar assinatura"), notice, el("p", { class: "loading", role: "status" }, "Carregando"));
    // Opening the link never cancels: only the button does (link scanners and previews must not unsubscribe anyone).
    const peek = await api.manage(token);
    if (stale(g)) return;
    if (cancelled.has(token) || (peek.kind === "ok" && peek.data.subscription.status === "cancelado")) {
      renderCancelled(true);
      return;
    }
    const btn = el("button", { type: "button", class: "btn btn-primary", id: "cancelar-agora" }, "Cancelar assinatura");
    const errBox = el("div", { role: "status" });
    // The status check timed out: say so with a retry, and still let the person cancel (cancelling does not depend on it).
    const timeout = peek.kind === "tempo" ? failure("tempo", () => void cancelView(gen)) : "";
    btn.addEventListener("click", () => void doCancel(g, token, errBox, btn));
    mount(
      h2("Cancelar assinatura"),
      notice,
      timeout,
      el("p", { class: "lead" }, "Com um toque você deixa de receber os concursos e o contato é apagado."),
      el("div", { class: "form-actions two" }, btn, linkBtn("#", "Manter assinatura")),
      errBox,
    );
  }

  return {
    /** Renders `route`. A route token is kept in memory for this view; the caller already removed it from the address bar. */
    show(route: Route): void {
      gen++;
      const g = gen;
      window.scrollTo(0, 0);
      if (route.name === "lista") return;
      if (route.name !== "assinar" && route.token) tokens[route.name] = route.token;
      if (route.name === "assinar") void subscribeView(g);
      else if (route.name === "confirmar") void confirmView(g);
      else if (route.name === "gerenciar") void manageView(g);
      else void cancelView(g);
    },
    /** Leaves the subscription screens (a pending call must not render afterwards). */
    hide(): void {
      gen++;
      root.replaceChildren();
    },
  };
}
