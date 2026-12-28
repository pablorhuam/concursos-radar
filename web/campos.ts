import { dayKey } from "../src/core/recency.js";
import type { Edital, Extracao } from "../src/core/types.js";

/** One row of the "datas e valores" block of an edital card. Pure data, no DOM. */
export type CampoEstado = "confirmado" | "nao_confirmado" | "ausente";

export interface CampoView {
  id: "inscricoes" | "prova" | "taxa" | "isencao" | "remuneracao";
  rotulo: string;
  estado: CampoEstado;
  /** One line per value. Empty when the field is absent: the UI then says "Não extraído" or "Extração em andamento". */
  linhas: string[];
  /** "busca" when the value (or part of a range) was found by the web search. Absent for the edital and for old data. */
  origem?: "busca";
  /** Page the busca value was read from: full URL for the link, host only for the text. */
  fonte?: { url: string; dominio: string };
}

export interface CamposView {
  campos: CampoView[];
  /** At least one shown value comes from the AI extraction, so the card carries the "confira" note. */
  porIA: boolean;
  /** The extraction of this edital is queued or running. */
  pendente: boolean;
  /** Some field is absent or unconfirmed, so the card points to the official edital. */
  precisaConferir: boolean;
}

const NBSP = /[\u00a0\u202f]/g;
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/** R$ 1.234,56 with a plain space (Intl uses a no-break space). null for anything that is not a finite number. */
export function formatBRL(n: number | null | undefined): string | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return brl.format(n).replace(NBSP, " ");
}

/** dd/mm/aaaa in Brasilia time; null when the input is not a date. */
export function formatDate(input: string | null | undefined): string | null {
  if (!input) return null;
  try {
    const [y, m, d] = dayKey(input).split("-");
    return `${d}/${m}/${y}`;
  } catch {
    return null;
  }
}

export function formatRange(de: string | null, ate: string | null): string | null {
  if (de && ate) return de === ate ? de : `De ${de} a ${ate}`;
  if (ate) return `Até ${ate}`;
  if (de) return `A partir de ${de}`;
  return null;
}

export function formatMoneyRange(min: number, max: number): string | null {
  const a = formatBRL(min);
  const b = formatBRL(max);
  if (!a || !b) return null;
  return min === max ? a : `${a} a ${b}`;
}

const NIVEL_ROTULO: Record<string, string> = {
  fundamental: "Fundamental",
  medio: "Médio",
  tecnico: "Técnico",
  superior: "Superior",
  outro: "Outro nível",
};

interface Picked<T> {
  valor: T;
  estado: "confirmado" | "nao_confirmado";
  ia: boolean;
  busca?: string;
}

type Campo<T> = { valor: T; status: "confirmado" | "nao_confirmado"; origem?: "edital" | "busca"; fonteUrl?: string } | undefined;

/** Origin of a shown value. A busca value without a usable https source still says "busca", just without the link. */
function origemDe(p: { busca?: string } | undefined): Pick<CampoView, "origem" | "fonte"> {
  if (!p || p.busca === undefined) return {};
  try {
    const u = new URL(p.busca);
    if (u.protocol === "https:") return { origem: "busca", fonte: { url: u.href, dominio: u.hostname } };
  } catch {
    // falls through: origin is shown without a link
  }
  return { origem: "busca" };
}

function viaBusca(x: Campo<unknown>): string | undefined {
  return x?.origem === "busca" ? (x.fonteUrl ?? "") : undefined;
}

/**
 * Which value to show. A confirmed extraction read in the edital wins. Then the legacy value (reported by the
 * deterministic source) is shown as confirmed: a busca value never takes its place. Only then a busca or unconfirmed
 * extraction is shown, labelled as such.
 */
function pick<T>(ex: Campo<T>, legacy: T | undefined): Picked<T> | undefined {
  if (ex?.status === "confirmado" && ex.origem !== "busca") return { valor: ex.valor, estado: "confirmado", ia: true };
  if (legacy !== undefined) return { valor: legacy, estado: "confirmado", ia: false };
  if (ex) return { valor: ex.valor, estado: ex.status, ia: true, busca: viaBusca(ex) };
  return undefined;
}

function pair(
  rotulo: CampoView["rotulo"],
  id: "inscricoes" | "isencao",
  de: Picked<string> | undefined,
  ate: Picked<string> | undefined,
): { view: CampoView; ia: boolean } {
  const text = formatRange(formatDate(de?.valor), formatDate(ate?.valor));
  const parts = [de, ate].filter((p): p is Picked<string> => p !== undefined);
  if (!text || parts.length === 0) return { view: { id, rotulo, estado: "ausente", linhas: [] }, ia: false };
  const estado = parts.some((p) => p.estado === "nao_confirmado") ? "nao_confirmado" : "confirmado";
  const origem = origemDe(parts.find((p) => p.busca !== undefined));
  return { view: { id, rotulo, estado, linhas: [text], ...origem }, ia: parts.some((p) => p.ia) };
}

function legacyRemuneracao(e: Edital): { min: number; max: number } | undefined {
  const v = e.cargos.map((c) => c.remuneracao).filter((n): n is number => typeof n === "number");
  return v.length ? { min: Math.min(...v), max: Math.max(...v) } : undefined;
}

/**
 * The five items of requirement R3, derived from `extracao` with the legacy fields as fallback.
 * Nothing is inferred: a missing value stays missing.
 */
export function camposDoEdital(e: Edital): CamposView {
  const x: Extracao = e.extracao ?? {};
  const out: CampoView[] = [];
  let ia = false;

  const insc = pair("Inscrições", "inscricoes", pick(x.inscricoesDe, e.inscricoesDe), pick(x.inscricoesAte, e.inscricoesAte));
  out.push(insc.view);
  ia ||= insc.ia;

  const prova = x.dataProva;
  const provaTexto = prova
    ? typeof prova.valor === "string"
      ? formatDate(prova.valor)
      : (() => {
          const de = formatDate(prova.valor.de);
          const ate = formatDate(prova.valor.ate);
          return de && ate ? (de === ate ? de : `${de} a ${ate}`) : null;
        })()
    : null;
  if (prova && provaTexto) {
    out.push({ id: "prova", rotulo: "Prova", estado: prova.status, linhas: [provaTexto], ...origemDe({ busca: viaBusca(prova) }) });
    ia = true;
  } else out.push({ id: "prova", rotulo: "Prova", estado: "ausente", linhas: [] });

  const taxa = x.taxaInscricao;
  let taxaLinhas: string[] = [];
  if (taxa) {
    const por = taxa.valor.porNivel ?? [];
    taxaLinhas = por.length
      ? por.flatMap((p) => {
          const v = formatBRL(p.valor);
          return v ? [`${NIVEL_ROTULO[p.nivel] ?? p.nivel}: ${v}`] : [];
        })
      : [formatMoneyRange(taxa.valor.min, taxa.valor.max)].filter((s): s is string => s !== null);
  }
  if (taxa && taxaLinhas.length) {
    out.push({ id: "taxa", rotulo: "Taxa de inscrição", estado: taxa.status, linhas: taxaLinhas, ...origemDe({ busca: viaBusca(taxa) }) });
    ia = true;
  } else out.push({ id: "taxa", rotulo: "Taxa de inscrição", estado: "ausente", linhas: [] });

  const isen = pair("Isenção da taxa", "isencao", pick(x.isencaoDe, undefined), pick(x.isencaoAte, undefined));
  out.push(isen.view);
  ia ||= isen.ia;

  const rem = pick(x.remuneracao, legacyRemuneracao(e));
  const remTexto = rem ? formatMoneyRange(rem.valor.min, rem.valor.max) : null;
  if (rem && remTexto) {
    out.push({ id: "remuneracao", rotulo: "Remuneração", estado: rem.estado, linhas: [remTexto], ...origemDe(rem) });
    ia ||= rem.ia;
  } else out.push({ id: "remuneracao", rotulo: "Remuneração", estado: "ausente", linhas: [] });

  return {
    campos: out,
    porIA: ia,
    pendente: e.extracaoStatus === "pendente",
    precisaConferir: out.some((c) => c.estado !== "confirmado" || c.origem === "busca"),
  };
}
