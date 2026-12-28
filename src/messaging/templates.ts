import { DIGEST_CAP } from "../core/subscription.js";
import { PAGE_LINKS } from "../core/subscription-api.js";
import type { Edital } from "../core/types.js";
import type { OutboundMessage } from "./ports.js";

export interface Links {
  siteBaseUrl: string;
  manageToken: string;
}

function page(site: string, path: string, token: string): string {
  return `${site.replace(/\/+$/, "")}${path.replace("{token}", encodeURIComponent(token))}`;
}

function footer(l: Links): { unsubscribeUrl: string; manageUrl: string; oneClickUnsubscribeUrl: string; text: string } {
  const unsubscribeUrl = page(l.siteBaseUrl, PAGE_LINKS.unsubscribe, l.manageToken);
  const manageUrl = page(l.siteBaseUrl, PAGE_LINKS.manage, l.manageToken);
  const oneClickUnsubscribeUrl = `${l.siteBaseUrl.replace(/\/+$/, "")}/api/unsubscribe?token=${encodeURIComponent(l.manageToken)}`;
  return {
    unsubscribeUrl,
    manageUrl,
    oneClickUnsubscribeUrl,
    text: `\nGerenciar assinatura: ${manageUrl}\nCancelar com um clique: ${unsubscribeUrl}\n`,
  };
}

/** Double opt-in message. The subscription stays inactive until the link is opened. */
export function confirmationMessage(subscriberId: string, key: string, l: Links, confirmToken: string): OutboundMessage {
  const f = footer(l);
  const confirmUrl = page(l.siteBaseUrl, PAGE_LINKS.confirm, confirmToken);
  return {
    kind: "confirmacao",
    subscriberId,
    idempotencyKey: key,
    subject: "Confirme sua assinatura do Concursos Radar",
    text:
      `Alguém pediu para receber avisos de concursos do Concursos Radar com este contato.\n` +
      `Para confirmar, abra o link (vale por 48 horas): ${confirmUrl}\n` +
      `Se não foi você, ignore esta mensagem: nada será enviado.\n` +
      f.text,
    unsubscribeUrl: f.unsubscribeUrl,
    oneClickUnsubscribeUrl: f.oneClickUnsubscribeUrl,
    manageUrl: f.manageUrl,
    whatsappParams: [confirmUrl],
  };
}

function line(e: Edital): string {
  const ate = e.inscricoesAte ? ` | inscrições até ${e.inscricoesAte.slice(8, 10)}/${e.inscricoesAte.slice(5, 7)}` : "";
  return `- ${e.titulo} (${e.orgao}/${e.uf})${ate}\n  ${e.urlOriginal}`;
}

export function digestMessage(subscriberId: string, key: string, l: Links, items: Edital[], total: number): OutboundMessage {
  const f = footer(l);
  const more = total - items.length;
  const head = total === 1 ? "1 edital novo" : `${total} editais novos`;
  const verMais = more > 0 ? `\n+ ${more} no site: ${l.siteBaseUrl.replace(/\/+$/, "")}/\n` : "";
  return {
    kind: "digest",
    subscriberId,
    idempotencyKey: key,
    subject: `${head} para os seus filtros`,
    text: `${head} para os seus filtros:\n\n${items.slice(0, DIGEST_CAP).map(line).join("\n")}\n${verMais}${f.text}`,
    unsubscribeUrl: f.unsubscribeUrl,
    oneClickUnsubscribeUrl: f.oneClickUnsubscribeUrl,
    manageUrl: f.manageUrl,
    whatsappParams: [`${head} para os seus filtros`, f.manageUrl],
  };
}
