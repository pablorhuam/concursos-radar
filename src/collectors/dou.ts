import { XMLParser } from "fast-xml-parser";
import { classifyEdital } from "../core/classify.js";
import { editalId } from "../core/dedupe.js";
import { normalizeText } from "../core/normalize.js";
import { dayKey } from "../core/recency.js";
import { isAllowedUrl } from "../core/allowlist.js";
import type { Edital } from "../core/types.js";
import type { Collector } from "./types.js";

export const USER_AGENT = "concursos-radar/1.0 (+https://github.com/pablorhuam/concursos-radar)";
export const DOU_FONTE = "dou";

/**
 * Where DOU Secao 3 documents come from. fetchDay returns the XML documents of one
 * publication day (yyyy-mm-dd) in the Imprensa Nacional INLABS article format.
 */
export interface DouSource {
  fetchDay(day: string): Promise<string[]>;
}

export class RobotsDisallowedError extends Error {
  constructor(url: string) {
    super(`robots.txt disallows fetching ${url}`);
    this.name = "RobotsDisallowedError";
  }
}

/** True when robots.txt (group "*" or our product token) forbids the path. Longest rule wins; Allow beats Disallow on ties. */
export function robotsAllows(robotsTxt: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === "allow" || field === "disallow") && current) {
      lastWasAgent = false;
      if (value !== "") current.rules.push({ allow: field === "allow", path: value });
    } else {
      lastWasAgent = false;
    }
  }
  const mine = groups.filter((g) => g.agents.includes("concursos-radar"));
  const applicable = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; len: number } | null = null;
  for (const g of applicable) {
    for (const r of g.rules) {
      if (!path.startsWith(r.path)) continue;
      if (!best || r.path.length > best.len || (r.path.length === best.len && r.allow)) {
        best = { allow: r.allow, len: r.path.length };
      }
    }
  }
  return best ? best.allow : true;
}

export interface HttpDouOptions {
  /** URL for a publication day, for example an authorized INLABS download endpoint. */
  urlForDay: (day: string) => string;
  fetchImpl?: typeof fetch;
  /** Minimum delay between requests (rate limit). */
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Extra headers, for example an authorization cookie supplied by the deployment. */
  headers?: Record<string, string>;
}

/**
 * HTTP DouSource that identifies itself, checks robots.txt of the target host before each
 * request (respecting it, never bypassing) and spaces requests out.
 */
export class HttpDouSource implements DouSource {
  private last = 0;
  constructor(private readonly opts: HttpDouOptions) {}

  private async pace(): Promise<void> {
    const wait = (this.opts.delayMs ?? 2000) - (Date.now() - this.last);
    if (wait > 0) await (this.opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(wait);
    this.last = Date.now();
  }

  async fetchDay(day: string): Promise<string[]> {
    const f = this.opts.fetchImpl ?? fetch;
    const target = new URL(this.opts.urlForDay(day));
    if (target.protocol !== "https:") throw new Error("DOU source must use https");
    await this.pace();
    const robots = await f(new URL("/robots.txt", target).toString(), { headers: { "User-Agent": USER_AGENT } });
    if (robots.ok && !robotsAllows(await robots.text(), target.pathname)) {
      throw new RobotsDisallowedError(target.toString());
    }
    await this.pace();
    const res = await f(target.toString(), { headers: { "User-Agent": USER_AGENT, ...this.opts.headers } });
    if (!res.ok) throw new Error(`DOU HTTP ${res.status} for ${day}`);
    return [await res.text()];
  }
}

export interface DouArticle {
  id: string;
  pubName: string;
  artType: string;
  pubDate: string;
  artCategory: string;
  url: string | undefined;
  identifica: string;
  ementa: string;
  texto: string;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
});

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse one INLABS XML document (root <xml> with one or more <article>). */
export function parseDouXml(xml: string): DouArticle[] {
  const doc = parser.parse(xml) as { xml?: { article?: unknown }; article?: unknown };
  const articles = asArray((doc.xml?.article ?? doc.article) as Record<string, unknown> | Record<string, unknown>[] | undefined);
  return articles.map((a) => {
    const body = (a["body"] ?? {}) as Record<string, unknown>;
    return {
      id: str(a["@_idMateria"]) || str(a["@_id"]),
      pubName: str(a["@_pubName"]),
      artType: str(a["@_artType"]),
      pubDate: str(a["@_pubDate"]),
      artCategory: str(a["@_artCategory"]),
      url: str(a["@_pdfPage"]) || undefined,
      identifica: stripHtml(str(body["Identifica"])),
      ementa: stripHtml(str(body["Ementa"])),
      texto: stripHtml(str(body["Texto"])),
    };
  });
}

function brDateToIso(d: string): string | undefined {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d.trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
}

const IS_EXAM = /\b(concurso publico|processo seletivo)\b/;
const NOT_EXAM = /\b(licitacao|pregao|tomada de precos|chamamento|dispensa|concorrencia)\b/;

export function isConcursoArticle(a: DouArticle): boolean {
  if (a.pubName !== "DO3") return false;
  const head = normalizeText(`${a.identifica} ${a.ementa}`);
  const body = normalizeText(a.texto.slice(0, 600));
  if (!/\bedital\b/.test(head) && !/\bedital\b/.test(normalizeText(a.artType))) return false;
  if (NOT_EXAM.test(head) || NOT_EXAM.test(body)) return false;
  return IS_EXAM.test(head) || IS_EXAM.test(body);
}

function parseCargos(texto: string): string[] {
  const m = /\bcargos?\s+(?:p[uú]blicos?\s+)?de\s+([^.;:]{3,300})/i.exec(texto);
  if (!m) return [];
  return (m[1] ?? "")
    .split(/,|\be\b/i)
    .map((s) => s.trim().replace(/^(de|do|da)\s+/i, ""))
    .filter((s) => s.length >= 3 && s.length <= 120)
    .slice(0, 50);
}

function parseInscricoesAte(texto: string): string | undefined {
  const m = /inscri[cç][oõ]es[^.]{0,120}?at[eé]\s+(?:o\s+dia\s+)?(\d{2})\/(\d{2})\/(\d{4})/i.exec(texto);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined;
}

function parseVagas(texto: string): number | undefined {
  const m = /(\d{1,3}(?:\.\d{3})*|\d+)\s*(?:\([^)]{1,60}\)\s*)?vagas/i.exec(texto);
  if (!m) return undefined;
  const n = Number((m[1] ?? "").replace(/\./g, ""));
  return Number.isInteger(n) && n > 0 && n < 1_000_000 ? n : undefined;
}

function parseNumeroAno(identifica: string): { numero?: string; ano?: number } {
  const n = /\bN[º°o]?\s*([0-9]+(?:\/[0-9]{4})?)/i.exec(identifica);
  const y = /DE\s+(?:\d{1,2}\s+DE\s+)?(?:[A-ZÇ]+\s+DE\s+)?(\d{4})\s*$/i.exec(identifica) ?? /(\d{4})\s*$/.exec(identifica);
  const numero = n?.[1]?.split("/")[0];
  const ano = y ? Number(y[1]) : n?.[1]?.includes("/") ? Number(n[1].split("/")[1]) : undefined;
  return {
    ...(numero ? { numero } : {}),
    ...(ano && ano >= 1990 && ano <= 2100 ? { ano } : {}),
  };
}

/** Convert a Secao 3 notice into an Edital (classified by rules). Null when not usable. */
export function articleToEdital(a: DouArticle, coletadoEm: string): Edital | null {
  const publicadoEm = brDateToIso(a.pubDate);
  if (!publicadoEm || !a.id) return null;
  const parts = a.artCategory.split("/").map((s) => s.trim()).filter(Boolean);
  const orgao = (parts[parts.length - 1] ?? "").slice(0, 200);
  if (!orgao) return null;
  const url = a.url && isAllowedUrl(a.url) ? a.url : `https://www.in.gov.br/web/dou/-/materia-${encodeURIComponent(a.id)}`;
  const { numero, ano } = parseNumeroAno(a.identifica);
  const nomes = parseCargos(a.texto);
  const vagas = parseVagas(a.texto);
  const inscricoesAte = parseInscricoesAte(a.texto);
  const titulo = (a.ementa || a.identifica).slice(0, 300) || "Edital";
  const { edital } = classifyEdital({
    id: "pending",
    fonte: DOU_FONTE,
    urlOriginal: url,
    orgao,
    esfera: "federal",
    uf: "DF",
    titulo,
    publicadoEm,
    ...(inscricoesAte ? { inscricoesAte } : {}),
    ...(vagas ? { vagas } : {}),
    ...(numero ? { numeroEdital: numero } : {}),
    ...(ano ? { anoEdital: ano } : {}),
    cargos: (nomes.length > 0 ? nomes : ["Cargos conforme edital"]).map((nome) => ({
      nome,
      escolaridade: "Conforme edital",
    })),
    carreiras: [],
    status: "aberto",
    coletadoEm,
  } as Parameters<typeof classifyEdital>[0]);
  return { ...edital, id: editalId(edital) };
}

export interface DouCollectorOptions {
  source: DouSource;
  /** How many publication days back to read, today included. */
  daysBack?: number;
}

export function createDouCollector(opts: DouCollectorOptions): Collector {
  const daysBack = opts.daysBack ?? 3;
  return {
    fonte: DOU_FONTE,
    async collect(now: Date): Promise<Edital[]> {
      const out: Edital[] = [];
      const coletadoEm = now.toISOString();
      for (let i = 0; i < daysBack; i += 1) {
        const day = dayKey(new Date(now.getTime() - i * 86_400_000));
        for (const xml of await opts.source.fetchDay(day)) {
          for (const a of parseDouXml(xml)) {
            if (!isConcursoArticle(a)) continue;
            const e = articleToEdital(a, coletadoEm);
            if (e) out.push(e);
          }
        }
      }
      return out;
    },
  };
}

