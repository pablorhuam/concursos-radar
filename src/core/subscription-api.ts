import { z } from "zod";
import { filtersInputSchema, canalSchema, frequenciaSchema } from "./subscription.js";

/**
 * Wire contract of the subscription API (routes under /api/). Shared by the Lambda and the web page, which
 * import these schemas instead of redefining them. Request schemas live in subscription.ts
 * (subscribeRequestSchema, tokenRequestSchema, manageUpdateSchema).
 *
 * Through CloudFront the distribution-wide custom error responses turn any origin 403 or 404 into the site's
 * index.html with status 404. So the web page must read a JSON body only on 2xx, 4xx other than 403/404, and 5xx,
 * and treat 404 as "route unavailable" without parsing it.
 */

export const API_ERROR_CODES = [
  "requisicao_invalida",
  "token_invalido",
  "muitas_tentativas",
  "origem_invalida",
  "proibido",
  "nao_encontrado",
  "metodo_nao_permitido",
  "tipo_nao_suportado",
  "corpo_grande",
  "envio_desativado",
  "erro_interno",
] as const;
export const apiErrorSchema = z.object({ ok: z.literal(false), code: z.enum(API_ERROR_CODES) });
export type ApiError = z.infer<typeof apiErrorSchema>;

/** GET /api/status */
export const statusResponseSchema = z.object({
  ok: z.literal(true),
  /** Preview and dev only: nothing is sent, links are shown on screen and a fake outbox can be read. */
  sandbox: z.boolean(),
  sendingEnabled: z.boolean(),
  consentTextVersion: z.string(),
});

/** POST /api/subscribe -> 202. Same body for a new, pending, active or suppressed contact (no enumeration). */
export const subscribeResponseSchema = z.object({
  ok: z.literal(true),
  sandbox: z.literal(true).optional(),
  /** Sandbox only, and only when a confirmation was actually issued. */
  confirmToken: z.string().optional(),
  /** Sandbox only: lets the page read the fake outbox of this subscriber. */
  manageToken: z.string().optional(),
});

/** POST /api/confirm -> 200 */
export const confirmResponseSchema = z.object({ ok: z.literal(true), status: z.literal("ativo"), manageToken: z.string() });

const publicSubscriptionSchema = z.object({
  status: z.enum(["pendente", "ativo", "cancelado"]),
  channel: canalSchema.optional(),
  /** Masked (a***@d***.com). The full contact is never returned. */
  contactMasked: z.string().optional(),
  frequency: frequenciaSchema,
  filters: filtersInputSchema,
  pending: z.object({ channel: canalSchema, contactMasked: z.string() }).optional(),
});
export type PublicSubscription = z.infer<typeof publicSubscriptionSchema>;

/** GET|POST /api/manage -> 200 */
export const manageResponseSchema = z.object({
  ok: z.literal(true),
  subscription: publicSubscriptionSchema,
  /** True when a (new) confirmation message was issued by this call. */
  confirmationSent: z.boolean().optional(),
  sandbox: z.literal(true).optional(),
  confirmToken: z.string().optional(),
});

/** POST /api/unsubscribe -> 200, idempotent */
export const unsubscribeResponseSchema = z.object({ ok: z.literal(true), status: z.literal("cancelado") });

/** GET /api/sandbox/outbox?manageToken=... -> 200 (sandbox only, otherwise 404) */
export const outboxResponseSchema = z.object({
  ok: z.literal(true),
  messages: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["confirmacao", "digest"]),
        channel: canalSchema,
        toMasked: z.string(),
        subject: z.string().optional(),
        text: z.string(),
        createdAt: z.iso.datetime({ offset: true }),
      }),
    )
    .max(50),
});
export type OutboxResponse = z.infer<typeof outboxResponseSchema>;

/** Hash-route paths the messages link to (the page, not the API). `{token}` is replaced by the token. */
export const PAGE_LINKS = {
  confirm: "/#/assinatura/confirmar/{token}",
  manage: "/#/assinatura/gerenciar/{token}",
  unsubscribe: "/#/assinatura/cancelar/{token}",
} as const;
