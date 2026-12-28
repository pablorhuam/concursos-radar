import carreirasFile from "../taxonomy/carreiras.json" with { type: "json" };
import { formatAtualizadoEm, isStale } from "../src/core/format.js";
import { normalizeText } from "../src/core/normalize.js";
import type { Edital, Meta } from "../src/core/types.js";
import { camposDoEdital } from "./campos.js";
import { createApi, hashWithoutToken, parseRoute } from "./assinatura.js";
import { createSubscriptionViews } from "./assinatura-view.js";
import { byId, el } from "./dom.js";
import { NIVEL_OPTIONS, activeCount, facetOptions, facetView, textFilter } from "./filters.js";
import {
  LoadError,
  applyFilters,
  buildQuery,
  daysLeft,
  formatDM,
  isNovo,
  loadData,
  parseQuery,
  recentSorted,
  EMPTY_FILTERS,
  type Filters,
} from "./data.js";

/** Replaced by esbuild (scripts/web-build.ts). Exposed so a smoke test can tell which build a browser actually runs. */
declare const __BUILD_ID__: string | undefined;
document.documentElement.dataset["build"] = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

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
  cargo: byId<HTMLInputElement>("cargo"),
  niveis: byId("niveis"),
  cidade: byId<HTMLSelectElement>("cidade"),
  orgao: byId<HTMLSelectElement>("orgao"),
  escolaridade: byId<HTMLSelectElement>("escolaridade"),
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
const nivelButtons = new Map<string, HTMLButtonElement>();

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

function toggleIn(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((c) => c !== id) : [...list, id];
}

function makeChip(label: string, attr: string, id: string, onToggle: () => void): HTMLButtonElement {
  const btn = el(
    "button",
    { type: "button", class: "chip", "aria-pressed": "false", [attr]: id },
    el("span", { class: "chip-l" }, label),
    el("span", { class: "chip-n" }),
  );
  btn.addEventListener("click", onToggle);
  return btn;
}

function buildChips(): void {
  const present = new Set(state.all.flatMap((e) => e.carreiras));
  const ids = carreirasFile.carreiras.map((c) => c.id).filter((id) => present.has(id as never) || state.filters.carreiras.includes(id));
  chipButtons.clear();
  const nodes = ids.map((id) => {
    const btn = makeChip(carreiraNome.get(id) ?? id, "data-carreira", id, () => {
      state.filters = { ...state.filters, carreiras: toggleIn(state.filters.carreiras, id) };
      render();
    });
    chipButtons.set(id, btn);
    return btn;
  });
  els.chips.replaceChildren(...nodes);

  nivelButtons.clear();
  els.niveis.replaceChildren(
    ...NIVEL_OPTIONS.map((n) => {
      const btn = makeChip(n.nome, "data-nivel", n.id, () => {
        state.filters = { ...state.filters, niveis: toggleIn(state.filters.niveis, n.id) };
        render();
      });
      nivelButtons.set(n.id, btn);
      return btn;
    }),
  );
}

function setChip(btn: HTMLButtonElement, pressed: boolean, n: number): void {
  btn.setAttribute("aria-pressed", String(pressed));
  btn.querySelector(".chip-n")?.replaceChildren(String(n), el("span", { class: "sr" }, ` ${plural(n, "concurso", "concursos")}`));
}

function updateChips(): void {
  const careers = Object.fromEntries(facetOptions(state.all, state.filters, "carreira").map((o) => [o.key, o.count]));
  for (const [id, btn] of chipButtons) setChip(btn, state.filters.carreiras.includes(id), careers[id] ?? 0);
  const niveis = Object.fromEntries(facetOptions(state.all, state.filters, "nivel").map((o) => [o.key, o.count]));
  for (const [id, btn] of nivelButtons) setChip(btn, state.filters.niveis.includes(id), niveis[id] ?? 0);
}

type SelectFacet = "uf" | "cidade" | "orgao" | "escolaridade";

/**
 * Rebuilds one select with counts under the other filters. The stored value is replaced by the option
 * that matches it ignoring case and accents, so a hand-edited link still selects the right option.
 */
function fillSelect(sel: HTMLSelectElement, facet: SelectFacet, all: string): string {
  const opts = facetOptions(state.all, state.filters, facet);
  const current = state.filters[facet];
  const key = (v: string) => (facet === "uf" ? v : normalizeText(v));
  const hit = opts.find((o) => key(o.value) === key(current));
  const value = hit?.value ?? "";
  sel.replaceChildren(el("option", { value: "" }, all), ...opts.map((o) => el("option", { value: o.value }, `${o.value} (${o.count})`)));
  sel.value = value;
  return value;
}

function updateSelects(): void {
  const f = state.filters;
  state.filters = {
    ...f,
    uf: fillSelect(els.uf, "uf", "Todos") || f.uf,
    cidade: fillSelect(els.cidade, "cidade", "Todas"),
    orgao: fillSelect(els.orgao, "orgao", "Todos"),
    escolaridade: fillSelect(els.escolaridade, "escolaridade", "Todas"),
  };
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

function camposBlock(v: ReturnType<typeof camposDoEdital>): HTMLElement {
  const dl = el("dl", { class: "campos" });
  for (const c of v.campos) {
    const dd = el("dd", { class: `campo-v ${c.estado}` });
    if (c.estado === "ausente") {
      dd.append(v.pendente ? "Extração em andamento" : "Não extraído");
    } else {
      for (const linha of c.linhas) dd.append(el("span", { class: "linha" }, linha.replace(/R\$ /g, "R$\u00a0")));
      if (c.origem === "busca") {
        const origem = el("span", { class: "linha origem" }, el("span", { class: "tag-busca" }, "Via busca na web"));
        if (c.fonte) {
          origem.append(
            el("a", { class: "fonte", href: c.fonte.url, target: "_blank", rel: "noopener noreferrer" }, `Fonte: ${c.fonte.dominio}`, el("span", { class: "sr" }, ", abre em nova aba")),
          );
        }
        dd.append(origem);
      }
      if (c.estado === "nao_confirmado") dd.append(el("span", { class: "linha" }, el("span", { class: "tag-nc" }, "Não confirmado"), "Confira no edital"));
    }
    dl.append(el("div", { class: "campo", "data-campo": c.id }, el("dt", {}, c.rotulo), dd));
  }
  const box = el("div", { class: "campos-box" }, dl);
  if (v.porIA) box.append(el("p", { class: "ia-nota" }, "Extraído por IA, confira no edital"));
  return box;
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

  const v = camposDoEdital(e);
  const link = el(
    "a",
    { class: v.precisaConferir ? "btn btn-link conferir" : "btn btn-link", href: e.urlOriginal, target: "_blank", rel: "noopener noreferrer" },
    "Ver edital oficial",
    el("span", { class: "sr" }, ` de ${e.orgao}, abre em nova aba`),
  );

  return el("li", { class: "card" }, head, el("p", { class: "titulo" }, e.titulo), meta, el("p", { class: "meta" }, facts.join(", ")), prazoBlock(e), camposBlock(v), tags, link);
}

function render(): void {
  updateSelects();
  const { filters } = state;
  updateChips();
  els.esfera.value = filters.esfera;
  if (document.activeElement !== els.cargo) els.cargo.value = filters.cargo;

  const history = window.history;
  history.replaceState(null, "", `${location.pathname}${buildQuery(filters)}${location.hash}`);

  const active = activeCount(filters);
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
  state.filters = { ...EMPTY_FILTERS, carreiras: [], niveis: [] };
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
  const uf = els.uf.value;
  const { cidade } = state.filters;
  // A city only makes sense inside its state: drop it when the new state has no edital in that city.
  const keep = cidade === "" || uf === "" || state.all.some((e) => e.uf === uf && facetView(e).cidades.has(normalizeText(cidade)));
  state.filters = { ...state.filters, uf, cidade: keep ? cidade : "" };
  render();
});
for (const [sel, key] of [
  [els.cidade, "cidade"],
  [els.orgao, "orgao"],
  [els.escolaridade, "escolaridade"],
] as const) {
  sel.addEventListener("change", () => {
    state.filters = { ...state.filters, [key]: sel.value };
    render();
  });
}
els.cargo.addEventListener("input", () => {
  state.filters = { ...state.filters, cargo: textFilter(els.cargo.value) };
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

// ---------- subscription screens (hash routes, same page) ----------

const subRoot = byId("assinatura");
/** Test-only override of the API timeout (E2E sets it before load); anything but a sane number keeps the default. */
const timeoutOverride = (window as unknown as { __CR_API_TIMEOUT_MS?: unknown }).__CR_API_TIMEOUT_MS;
const views = createSubscriptionViews(subRoot, {
  api: createApi((input, init) => fetch(input, init), typeof timeoutOverride === "number" && timeoutOverride >= 100 && timeoutOverride <= 60_000 ? { timeoutMs: timeoutOverride } : {}),
  getFilters: () => state.filters,
  carreiras: carreirasFile.carreiras,
});

/** Shows the list or a subscription screen. A token in the hash is read once, then removed from the address bar. */
function route(fromHashChange: boolean): void {
  const r = parseRoute(location.hash);
  const inSub = r.name !== "lista";
  document.body.classList.toggle("view-sub", inSub);
  subRoot.hidden = !inSub;
  if (!inSub) {
    views.hide();
    if (fromHashChange) els.heading.focus();
    return;
  }
  const clean = hashWithoutToken(r);
  if (location.hash !== clean) history.replaceState(null, "", `${location.pathname}${location.search}${clean}`);
  views.show(r);
}
window.addEventListener("hashchange", () => route(true));
route(false);

void start();
