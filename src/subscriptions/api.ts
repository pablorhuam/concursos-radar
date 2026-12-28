import { CONSENT_TEXT_VERSION, manageUpdateSchema, subscribeRequestSchema, tokenRequestSchema, tokenSchema } from "../core/subscription.js";
import type { ApiError } from "../core/subscription-api.js";
import { SubscriptionService } from "./service.js";
import { safeEqual } from "./tokens.js";

export interface ApiRequest {
  method: string;
  /** Path as received, for example /api/subscribe. */
  path: string;
  query: Record<string, string>;
  /** Lowercase names. */
  headers: Record<string, string>;
  body: string | undefined;
  /** Socket address of the caller; only used when CloudFront did not forward the viewer address. */
  sourceIp: string;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface ApiConfig {
  sandbox: boolean;
  sendingEnabled: boolean;
  /**
   * Shared secret that CloudFront adds as x-origin-verify. When set, a request without it is refused with 403
   * before any work (the Function URL itself is public, auth NONE). Unset only in unit tests.
   */
  originVerify?: string | undefined;
  /** Base URL of the site, resolved lazily; used to refuse a browser Origin that is not the site. */
  siteBaseUrl: () => Promise<string>;
}

export const MAX_BODY_BYTES = 4096;

const BASE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): ApiResponse {
  return { status, headers: { ...BASE_HEADERS, ...extra }, body: JSON.stringify(body) };
}

const fail = (status: number, code: ApiError["code"], extra: Record<string, string> = {}): ApiResponse => json(status, { ok: false, code } satisfies ApiError, extra);

/** "198.51.100.10:46532" or "[2001:db8::1]:46532" or "2001:db8::1:46532" -> address part. */
export function viewerIp(header: string | undefined, fallback: string): string {
  if (!header) return fallback;
  const i = header.lastIndexOf(":");
  const addr = i > 0 ? header.slice(0, i) : header;
  return addr.replace(/^\[|\]$/g, "").slice(0, 64) || fallback;
}

const ROUTES: Record<string, string[]> = {
  "/api/status": ["GET"],
  "/api/subscribe": ["POST"],
  "/api/confirm": ["POST"],
  "/api/manage": ["GET", "POST"],
  "/api/unsubscribe": ["POST"],
  "/api/sandbox/outbox": ["GET"],
};

/** Pure request handler: no AWS, no globals. Everything it needs comes from `service` and `cfg`. */
export async function handleApi(req: ApiRequest, service: SubscriptionService, cfg: ApiConfig, log: (m: string, f?: Record<string, unknown>) => void): Promise<ApiResponse> {
  try {
    if (cfg.originVerify !== undefined && !safeEqual(req.headers["x-origin-verify"] ?? "", cfg.originVerify)) return fail(403, "proibido");

    const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
    const allowed = ROUTES[path];
    if (!allowed || (path.startsWith("/api/sandbox/") && !cfg.sandbox)) return fail(404, "nao_encontrado");
    const method = req.method.toUpperCase();
    if (!allowed.includes(method)) return fail(405, "metodo_nao_permitido", { allow: allowed.join(", ") });

    if (method === "POST") {
      // Same origin only. No CORS headers are ever sent; a browser Origin that is not the site is refused.
      const origin = req.headers["origin"];
      if (origin !== undefined && origin !== new URL(await cfg.siteBaseUrl()).origin) return fail(403, "origem_invalida");
    }

    const ip = viewerIp(req.headers["cloudfront-viewer-address"], req.sourceIp);

    if (path === "/api/status") {
      return json(200, { ok: true, sandbox: cfg.sandbox, sendingEnabled: cfg.sendingEnabled, consentTextVersion: CONSENT_TEXT_VERSION });
    }

    if (path === "/api/sandbox/outbox") {
      const t = tokenSchema.safeParse(req.query["manageToken"]);
      if (!t.success) return fail(400, "token_invalido");
      const messages = await service.outbox(t.data);
      return messages ? json(200, { ok: true, messages }) : fail(400, "token_invalido");
    }

    if (path === "/api/manage" && method === "GET") {
      const t = tokenSchema.safeParse(req.query["token"]);
      if (!t.success) return fail(400, "token_invalido");
      const r = await service.getManage(t.data);
      return r.kind === "ok" ? json(200, { ok: true, subscription: r.subscription }) : fail(400, "token_invalido");
    }

    // ---- POST bodies ----
    const ctype = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
    const oneClick = path === "/api/unsubscribe" && ctype === "application/x-www-form-urlencoded";
    if (ctype !== "application/json" && !oneClick) return fail(415, "tipo_nao_suportado");
    const raw = req.body ?? "";
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return fail(413, "corpo_grande");

    let payload: unknown;
    if (oneClick) {
      // RFC 8058: the mailbox provider POSTs "List-Unsubscribe=One-Click" to the URL from the header, token in the query.
      if (new URLSearchParams(raw).get("List-Unsubscribe") !== "One-Click") return fail(400, "requisicao_invalida");
      payload = { token: req.query["token"] };
    } else {
      try {
        payload = JSON.parse(raw);
      } catch {
        return fail(400, "requisicao_invalida");
      }
    }

    switch (path) {
      case "/api/subscribe": {
        const p = subscribeRequestSchema.safeParse(payload);
        if (!p.success) return fail(400, "requisicao_invalida");
        // Nothing is collected that can never be used: outside the sandbox, with sending off, signup is closed.
        if (!cfg.sandbox && !cfg.sendingEnabled) return fail(503, "envio_desativado");
        const r = await service.subscribe(
          { channel: p.data.channel, contact: p.data.contact, frequency: p.data.frequency, filters: p.data.filters, consentTextVersion: p.data.consentTextVersion },
          ip,
        );
        if (r.kind === "rate_limited") return fail(429, "muitas_tentativas", { "retry-after": "3600" });
        if (r.kind === "send_failed") return fail(500, "erro_interno");
        return json(202, { ok: true, ...(cfg.sandbox ? { sandbox: true as const } : {}), ...(r.confirmToken ? { confirmToken: r.confirmToken } : {}), ...(r.manageToken ? { manageToken: r.manageToken } : {}) });
      }
      case "/api/confirm": {
        const p = tokenRequestSchema.safeParse(payload);
        if (!p.success) return fail(400, "requisicao_invalida");
        const r = await service.confirm(p.data.token);
        return r.kind === "ok" ? json(200, { ok: true, status: "ativo", manageToken: r.manageToken }) : fail(400, "token_invalido");
      }
      case "/api/unsubscribe": {
        const p = tokenRequestSchema.safeParse(payload);
        if (!p.success) return fail(400, "requisicao_invalida");
        const r = await service.unsubscribe(p.data.token);
        return r.kind === "ok" ? json(200, { ok: true, status: "cancelado" }) : fail(400, "token_invalido");
      }
      case "/api/manage": {
        const p = manageUpdateSchema.safeParse(payload);
        if (!p.success) return fail(400, "requisicao_invalida");
        const { token, ...u } = p.data;
        const r = await service.updateManage(token, u);
        if (r.kind === "invalid") return fail(400, "token_invalido");
        if (r.kind === "bad_request") return fail(400, "requisicao_invalida");
        if (r.kind === "send_failed") return fail(500, "erro_interno");
        return json(200, {
          ok: true,
          subscription: r.subscription,
          ...(r.confirmationSent ? { confirmationSent: true } : {}),
          ...(cfg.sandbox && r.confirmToken ? { sandbox: true as const, confirmToken: r.confirmToken } : {}),
        });
      }
    }
    return fail(404, "nao_encontrado");
  } catch (err) {
    // Never the message or stack: they could carry request data. Only the error class name.
    log("api error", { path: req.path, error: err instanceof Error ? err.name : "error" });
    return fail(500, "erro_interno");
  }
}

