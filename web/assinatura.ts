import { z } from "zod";
import { NIVEL_OPTIONS, type Filters } from "../src/core/filters.js";
import {
  apiErrorSchema,
  confirmResponseSchema,
  manageResponseSchema,
  outboxResponseSchema,
  statusResponseSchema,
  subscribeResponseSchema,
  unsubscribeResponseSchema,
} from "../src/core/subscription-api.js";
import { normalizeContact, tokenSchema, type Canal, type Frequencia } from "../src/core/subscription.js";

/**
 * Pure helpers of the subscription screens: hash routes, form validation, filter summary and the API client.
 * No DOM here, so vitest covers them in node. Nothing in this file logs: contacts and tokens never reach a log.
 */

// ---------- routes ----------

export type Route =
  | { name: "lista" }
  | { name: "assinar" }
  /** `token` is null when the link has none or it is malformed (the view then explains and offers a way out). */
  | { name: "confirmar" | "gerenciar" | "cancelar"; token: string | null };

const ACTIONS = { confirmar: "confirmar", gerenciar: "gerenciar", cancelar: "cancelar" } as const;

/** Hash routes: #/assinar and the PAGE_LINKS of the messages, #/assinatura/{confirmar|gerenciar|cancelar}/{token}. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, "");
  if (path === "/assinar") return { name: "assinar" };
  const m = /^\/assinatura\/(confirmar|gerenciar|cancelar)(?:\/([^/?#]*))?$/.exec(path);
  if (!m) return { name: "lista" };
  const name = ACTIONS[m[1] as keyof typeof ACTIONS];
  let token: string | null = null;
  if (m[2]) {
    try {
      const parsed = tokenSchema.safeParse(decodeURIComponent(m[2]));
      token = parsed.success ? parsed.data : null;
    } catch {
      token = null;
    }
  }
  return { name, token };
}

/** Address shown after the token was read: same route, no token. */
export function hashWithoutToken(route: Route): string {
  return route.name === "confirmar" || route.name === "gerenciar" || route.name === "cancelar" ? `#/assinatura/${route.name}` : route.name === "assinar" ? "#/assinar" : "";
}

// ---------- labels ----------

export const FREQUENCIA_OPCOES: { id: Frequencia; rotulo: string }[] = [
  { id: "cada-atualizacao", rotulo: "A cada atualização (até 4 vezes por dia)" },
  { id: "diaria", rotulo: "Uma vez por dia, 8h" },
  { id: "semanal", rotulo: "Uma vez por semana, segunda 8h" },
];

export function frequenciaRotulo(f: Frequencia): string {
  return FREQUENCIA_OPCOES.find((o) => o.id === f)?.rotulo ?? f;
}

export const CANAL_ROTULO: Record<Canal, string> = { email: "E-mail", whatsapp: "WhatsApp" };

// ---------- form validation ----------

export type ContactCheck = { ok: true; value: string } | { ok: false; message: string };

/** Same normalisation as the server (shared function), with a message the reader can act on. */
export function checkContact(channel: Canal, raw: string): ContactCheck {
  if (raw.trim() === "") return { ok: false, message: channel === "email" ? "Informe o e-mail" : "Informe o número do WhatsApp" };
  const value = normalizeContact(channel, raw);
  if (value !== null) return { ok: true, value };
  return {
    ok: false,
    message: channel === "email" ? "E-mail inválido. Exemplo: nome@exemplo.com.br" : "Número inválido. Use DDD e número (11 91234-5678) ou o formato internacional (+55 11 91234-5678)",
  };
}

// ---------- filters ----------

function names(ids: string[], nome: (id: string) => string): string {
  return ids.map(nome).join(", ");
}

/** One readable line per active filter. Empty list means "all concursos". */
export function resumoFiltros(f: Filters, carreiraNome: (id: string) => string): string[] {
  const out: string[] = [];
  if (f.carreiras.length) out.push(`Carreira: ${names(f.carreiras, carreiraNome)}`);
  if (f.niveis.length) out.push(`Nível: ${names(f.niveis, (id) => NIVEL_OPTIONS.find((n) => n.id === id)?.nome ?? id)}`);
  if (f.uf) out.push(`Estado: ${f.uf}`);
  if (f.esfera) out.push(`Esfera: ${f.esfera.charAt(0).toUpperCase()}${f.esfera.slice(1)}`);
  if (f.cidade) out.push(`Cidade: ${f.cidade}`);
  if (f.orgao) out.push(`Órgão: ${f.orgao}`);
  if (f.escolaridade) out.push(`Escolaridade: ${f.escolaridade}`);
  if (f.cargo) out.push(`Cargo: ${f.cargo}`);
  return out;
}

export function semFiltros(f: Filters): boolean {
  return resumoFiltros(f, (id) => id).length === 0;
}

// ---------- API client ----------

export type ApiResult<T> =
  | { kind: "ok"; data: T }
  /** 503 envio_desativado: signup is closed in this environment. */
  | { kind: "fechado" }
  /** 429 muitas_tentativas. */
  | { kind: "limite" }
  /** 400 token_invalido: unknown, expired, used or revoked link. */
  | { kind: "token" }
  /** Any other 4xx with a valid error body (the page sent something the server refuses). */
  | { kind: "recusado" }
  /** 403/404/405: the route is not there (CloudFront rewrites origin 403/404 to index.html with status 404). Body is never parsed. */
  | { kind: "indisponivel" }
  /** 5xx, or a 2xx/4xx whose body is not the contract. */
  | { kind: "servidor" }
  /** fetch itself failed: offline, DNS, blocked. */
  | { kind: "rede" }
  /** No answer within the timeout (API_TIMEOUT_MS): cold start, deploy in progress, bad mobile network. */
  | { kind: "tempo" };

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Longest wait for one API answer. Without it a hung request leaves the screen on "Carregando" forever.
 * 10 s covers a Lambda cold start with margin and is still short enough to offer "Tentar novamente" on a bad mobile network.
 */
export const API_TIMEOUT_MS = 10_000;

async function call<T>(f: FetchFn, timeoutMs: number, method: "GET" | "POST", path: string, schema: z.ZodType<T>, body?: unknown): Promise<ApiResult<T>> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"tempo">((resolve) => {
    timer = setTimeout(() => {
      resolve("tempo");
      ctl.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([timedOut.then((): ApiResult<T> => ({ kind: "tempo" })), exchange(f, ctl.signal, method, path, schema, body)]);
  } finally {
    clearTimeout(timer);
  }
}

async function exchange<T>(f: FetchFn, signal: AbortSignal, method: "GET" | "POST", path: string, schema: z.ZodType<T>, body?: unknown): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await f(path, {
      method,
      signal,
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    return { kind: "rede" };
  }
  if (res.status === 403 || res.status === 404 || res.status === 405) return { kind: "indisponivel" };
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { kind: "servidor" };
  }
  if (res.ok) {
    const parsed = schema.safeParse(json);
    return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "servidor" };
  }
  const err = apiErrorSchema.safeParse(json);
  if (err.success && (res.status === 503 || err.data.code === "envio_desativado")) return { kind: "fechado" };
  if (!err.success || res.status >= 500) return { kind: "servidor" };
  if (res.status === 429) return { kind: "limite" };
  if (err.data.code === "token_invalido") return { kind: "token" };
  return { kind: "recusado" };
}

export interface SubscribeInput {
  channel: Canal;
  contact: string;
  frequency: Frequencia;
  filters: Filters;
  consentTextVersion: string;
}

export interface ManageChange {
  frequency?: Frequencia;
  filters?: Filters;
  channel?: Canal;
  contact?: string;
  resendConfirmation?: true;
}

export function createApi(f: FetchFn, opts: { timeoutMs?: number } = {}) {
  const t = opts.timeoutMs ?? API_TIMEOUT_MS;
  return {
    status: () => call(f, t, "GET", "/api/status", statusResponseSchema),
    subscribe: (i: SubscribeInput) => call(f, t, "POST", "/api/subscribe", subscribeResponseSchema, { ...i, consent: true }),
    confirm: (token: string) => call(f, t, "POST", "/api/confirm", confirmResponseSchema, { token }),
    manage: (token: string) => call(f, t, "GET", `/api/manage?token=${encodeURIComponent(token)}`, manageResponseSchema),
    update: (token: string, change: ManageChange) => call(f, t, "POST", "/api/manage", manageResponseSchema, { token, ...change }),
    unsubscribe: (token: string) => call(f, t, "POST", "/api/unsubscribe", unsubscribeResponseSchema, { token }),
    outbox: (manageToken: string) => call(f, t, "GET", `/api/sandbox/outbox?manageToken=${encodeURIComponent(manageToken)}`, outboxResponseSchema),
  };
}

export type Api = ReturnType<typeof createApi>;

/** Reader-facing text for a failed call. `retry` says whether trying again can help. */
export function mensagemErro(kind: Exclude<ApiResult<unknown>["kind"], "ok">): { titulo: string; texto: string; retry: boolean } {
  switch (kind) {
    case "limite":
      return { titulo: "Muitas tentativas", texto: "Tente de novo em cerca de 1 hora.", retry: false };
    case "rede":
      return { titulo: "Sem conexão", texto: "Verifique a internet e tente de novo. Nada foi enviado.", retry: true };
    case "tempo":
      return { titulo: "Demorou demais", texto: "O servidor não respondeu a tempo. Tente de novo. Nada foi enviado.", retry: true };
    case "fechado":
    case "indisponivel":
      return { titulo: "Cadastro indisponível", texto: "O cadastro não está disponível agora. Nenhum dado foi guardado.", retry: false };
    case "token":
      return { titulo: "Link vencido ou inválido", texto: "Este link já foi usado, venceu ou foi trocado por outro.", retry: false };
    case "recusado":
      return { titulo: "Dados não aceitos", texto: "Confira os campos e tente de novo.", retry: true };
    case "servidor":
      return { titulo: "Erro no servidor", texto: "Não foi possível concluir. Tente de novo em instantes.", retry: true };
  }
}

// ---------- consent ----------

/**
 * Text shown next to the consent checkbox. Its version is CONSENT_TEXT_VERSION (src/core/subscription.ts): any change
 * of meaning here must bump that constant, so the stored consent says which wording the person saw.
 */
export const CONSENT_TEXT =
  "Autorizo o envio dos concursos que combinam com os filtros escolhidos, na frequência escolhida. Uso este contato só para isso e posso cancelar quando quiser, por um link em toda mensagem.";
