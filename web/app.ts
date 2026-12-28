import carreirasFile from "../taxonomy/carreiras.json" with { type: "json" };
import { formatAtualizadoEm, isStale } from "../src/core/format.js";
import type { Edital, Meta } from "../src/core/types.js";
import {
  LoadError,
  applyFilters,
  buildQuery,
  careerCounts,
  daysLeft,
  formatDM,
  isNovo,
  loadData,
  parseQuery,
  recentSorted,
  EMPTY_FILTERS,
  type Filters,
} from "./data.js";

type Child = Node | string;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

const carreiraNome = new Map(carreirasFile.carreiras.map((c) => [c.id, c.nome]));
const ESFERA_NOME: Record<string, string> = { federal: "Federal", estadual: "Estadual", municipal: "Municipal" };
/** Deadline rail is drawn against this many days; longer deadlines fill the rail. */
const RAIL_DAYS = 30;
const URGENT_DAYS = 5;

const els = {
  updated: byId("updated"),
  banners: byId("banners"),
  filters: byId("filtros"),
  chips: byId("chips"),
  uf: byId<HTMLSelectElement>("uf"),
  esfera: byId<HTMLSelectElement>("esfera"),
  limpar: byId<HTMLButtonElement>("limpar"),
  fechar: byId<HTMLButtonElement>("fechar"),
  toggle: byId<HTMLButtonElement>("filtros-toggle"),
  ativos: byId("filtros-ativos"),
  heading: byId("resultados"),
  count: byId("count"),
  state: byId("state"),
  list: byId("lista"),
};

interface AppState {
  all: Edital[];
  meta: Meta | null;
  /** Items of editais.json that failed validation and were left out of the list. */
  skipped: number;
  filters: Filters;
  now: Date;
}

const state: AppState = { all: [], meta: null, skipped: 0, filters: parseQuery(location.search), now: new Date() };
const chipButtons = new Map<string, HTMLButtonElement>();

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function setBusy(busy: boolean): void {
  els.list.setAttribute("aria-busy", String(busy));
}

function clearState(): void {
  els.state.replaceChildren();
}

function renderLoading(): void {
  setBusy(true);
  els.count.textContent = "";
  els.state.replaceChildren(el("p", { class: "loading" }, "Carregando concursos"));
  els.list.replaceChildren(
    ...[0, 1, 2].map(() =>
      el("li", { class: "card skeleton", "aria-hidden": "true" }, el("span", { class: "sk sk-1" }), el("span", { class: "sk sk-2" }), el("span", { class: "sk sk-3" })),
    ),
  );
}

function renderError(err: unknown): void {
  setBusy(false);
  els.list.replaceChildren();
  els.count.textContent = "";
  let detail = "Verifique a conexão e tente de novo.";
  if (err instanceof LoadError) {
    if (err.kind === "http") detail = `O servidor respondeu com erro (${err.detail.split(" ").pop() ?? ""}). Tente de novo em instantes.`;
    if (err.kind === "formato") detail = "Os dados recebidos estão em formato inesperado. Tente de novo em instantes.";
  }
  const retry = el("button", { type: "button", class: "btn btn-primary" }, "Tentar novamente");
  retry.addEventListener("click", () => void start());
  els.state.replaceChildren(
    el("div", { class: "notice-box error", role: "alert" }, el("h3", {}, "Não foi possível carregar os concursos"), el("p", {}, detail), retry),
  );
  els.banners.replaceChildren();
  els.updated.textContent = "";
}

function renderBanners(meta: Meta): void {
  const banners: HTMLElement[] = [];
  if (meta.sample) {
    const body = el("div", { class: "notice-box sample" }, el("h3", {}, "Dados de amostra, não são editais reais"));
    if (meta.banner) body.append(el("p", {}, meta.banner));
    banners.push(body);
  }
  if (isStale(meta.lastSuccessAt, state.now)) {
    banners.push(
      el(
        "div",
        { class: "notice-box stale", role: "status" },
        el("h3", {}, "Dados podem estar desatualizados"),
        el(
          "p",
          {},
          meta.lastSuccessAt
            ? "A última coleta com sucesso foi há mais de 12 horas. Confira no edital oficial antes de se inscrever."
            : "Nenhuma coleta foi concluída ainda. Confira no edital oficial antes de se inscrever.",
        ),
      ),
    );
  }
  if (state.skipped > 0) {
    banners.push(
      el(
        "div",
        { class: "notice-box stale", role: "status", id: "ignorados" },
        el("h3", {}, `${state.skipped} ${plural(state.skipped, "concurso ignorado", "concursos ignorados")}`),
        el("p", {}, "Alguns dados vieram em formato inválido e não são exibidos. Confira no edital oficial."),
      ),
    );
  }
  els.banners.replaceChildren(...banners);
}

function buildChips(): void {
  const present = new Set(state.all.flatMap((e) => e.carreiras));
  const ids = carreirasFile.carreiras.map((c) => c.id).filter((id) => present.has(id as never) || state.filters.carreiras.includes(id));
  chipButtons.clear();
  const nodes = ids.map((id) => {
    const label = el("span", { class: "chip-l" }, carreiraNome.get(id) ?? id);
    const n = el("span", { class: "chip-n" });
    const btn = el("button", { type: "button", class: "chip", "aria-pressed": "false", "data-carreira": id }, label, n);
    btn.addEventListener("click", () => {
      const sel = state.filters.carreiras;
      state.filters = { ...state.filters, carreiras: sel.includes(id) ? sel.filter((c) => c !== id) : [...sel, id] };
      render();
    });
    chipButtons.set(id, btn);
    return btn;
  });
  els.chips.replaceChildren(...nodes);

  const ufs = [...new Set([...state.all.map((e) => e.uf), ...(state.filters.uf ? [state.filters.uf] : [])])].sort();
  els.uf.replaceChildren(el("option", { value: "" }, "Todos"), ...ufs.map((u) => el("option", { value: u }, u)));
}

function updateChips(): void {
  const counts = careerCounts(state.all, state.filters);
  for (const [id, btn] of chipButtons) {
    const pressed = state.filters.carreiras.includes(id);
    btn.setAttribute("aria-pressed", String(pressed));
    const n = counts[id] ?? 0;
    const chipN = btn.querySelector(".chip-n");
    chipN?.replaceChildren(String(n), el("span", { class: "sr" }, ` ${plural(n, "concurso", "concursos")}`));
  }
}

function prazoBlock(e: Edital): HTMLElement {
  const left = daysLeft(e, state.now);
  if (left === null || !e.inscricoesAte) {
    return el("div", { class: "prazo" }, el("p", { class: "prazo-data" }, "Inscrições: prazo não informado no edital"));
  }
  const urgent = left <= URGENT_DAYS;
  const big = left === 0 ? "Hoje" : String(left);
  const unit = left === 0 ? "último dia para se inscrever" : plural(left, "dia para se inscrever", "dias para se inscrever");
  const pct = Math.max(4, Math.min(100, Math.round((left / RAIL_DAYS) * 100)));
  const fill = el("span");
  fill.style.setProperty("--p", `${pct}%`);
  return el(
    "div",
    { class: urgent ? "prazo urgent" : "prazo" },
    el("p", { class: "prazo-dias" }, el("span", { class: "n" }, big), " ", el("span", { class: "u" }, unit)),
    el("div", { class: "rail", "aria-hidden": "true" }, fill),
    el("p", { class: "prazo-data" }, `Inscrições até ${formatDM(e.inscricoesAte)}`),
  );
}

function card(e: Edital): HTMLElement {
  const local = e.municipio ? `${e.municipio}, ${e.uf}` : e.uf;
  const meta = el("p", { class: "meta" }, `${local}, ${(ESFERA_NOME[e.esfera] ?? e.esfera).toLowerCase()}`);
  const facts: string[] = [];
  if (e.banca) facts.push(`Banca ${e.banca}`);
  if (e.vagas !== undefined) facts.push(`${e.vagas} ${plural(e.vagas, "vaga", "vagas")}`);
  facts.push(`Publicado em ${formatDM(e.publicadoEm)}`);

  const head = el("div", { class: "card-head" }, el("h3", { class: "orgao" }, e.orgao));
  if (isNovo(e, state.now)) head.append(el("span", { class: "novo" }, "Novo"));

  const tags = el("ul", { class: "tags", "aria-label": "Carreiras" }, ...e.carreiras.map((c) => el("li", {}, carreiraNome.get(c) ?? c)));

  const link = el(
    "a",
    { class: "btn btn-link", href: e.urlOriginal, target: "_blank", rel: "noopener noreferrer" },
    "Ver edital oficial",
    el("span", { class: "sr" }, ` de ${e.orgao}, abre em nova aba`),
  );

  return el("li", { class: "card" }, head, el("p", { class: "titulo" }, e.titulo), meta, el("p", { class: "meta" }, facts.join(", ")), prazoBlock(e), tags, link);
}

function render(): void {
  const { filters } = state;
  updateChips();
  els.uf.value = filters.uf;
  els.esfera.value = filters.esfera;

  const history = window.history;
  history.replaceState(null, "", `${location.pathname}${buildQuery(filters)}${location.hash}`);

  const active = filters.carreiras.length + (filters.uf ? 1 : 0) + (filters.esfera ? 1 : 0);
  els.ativos.hidden = active === 0;
  els.ativos.textContent = String(active);
  els.limpar.disabled = active === 0;

  const shown = applyFilters(state.all, filters);
  els.fechar.textContent = `Ver ${shown.length} ${plural(shown.length, "concurso", "concursos")}`;
  els.count.textContent = shown.length === 0 ? "Nenhum concurso encontrado" : `${shown.length} ${plural(shown.length, "concurso encontrado", "concursos encontrados")}`;
  setBusy(false);

  if (shown.length === 0) {
    const filtered = active > 0;
    const box = el(
      "div",
      { class: "notice-box empty" },
      el("h3", {}, filtered ? "Nenhum concurso com esses filtros" : "Nenhum concurso recente por aqui"),
      el("p", {}, filtered ? "Remova um filtro para ver mais resultados." : "Volte mais tarde para ver novos editais."),
    );
    if (filtered) {
      const clear = el("button", { type: "button", class: "btn btn-primary" }, "Limpar filtros");
      clear.addEventListener("click", () => {
        clearFilters();
        els.heading.focus();
      });
      box.append(clear);
    }
    els.state.replaceChildren(box);
    els.list.replaceChildren();
    return;
  }
  clearState();
  els.list.replaceChildren(...shown.map(card));
}

function clearFilters(): void {
  state.filters = { ...EMPTY_FILTERS, carreiras: [] };
  render();
}

function setSheet(open: boolean): void {
  els.filters.classList.toggle("open", open);
  els.toggle.setAttribute("aria-expanded", String(open));
}

async function start(): Promise<void> {
  renderLoading();
  try {
    const { editais, skipped, meta } = await loadData((input, init) => fetch(input, init));
    state.now = new Date();
    state.meta = meta;
    state.skipped = skipped;
    state.all = recentSorted(editais, state.now);
    els.updated.textContent = meta.lastSuccessAt ? formatAtualizadoEm(meta.lastSuccessAt) : "Sem atualização registrada";
    renderBanners(meta);
    buildChips();
    render();
  } catch (err) {
    renderError(err);
  }
}

els.uf.addEventListener("change", () => {
  state.filters = { ...state.filters, uf: els.uf.value };
  render();
});
els.esfera.addEventListener("change", () => {
  state.filters = { ...state.filters, esfera: els.esfera.value };
  render();
});
els.limpar.addEventListener("click", clearFilters);
els.toggle.addEventListener("click", () => setSheet(els.toggle.getAttribute("aria-expanded") !== "true"));
els.fechar.addEventListener("click", () => {
  setSheet(false);
  els.toggle.focus();
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && els.toggle.getAttribute("aria-expanded") === "true") {
    setSheet(false);
    els.toggle.focus();
  }
});

void start();
