import allowed from "../../taxonomy/allowed-hosts.json" with { type: "json" };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * True only for https URLs whose host is the allowed domain or a real subdomain of it.
 * Rejects http, userinfo, explicit ports, IP hosts (v4/v6, including numeric forms the URL parser
 * normalizes) and lookalikes such as gov.br.evil.com or evilgov.br.
 */
export function isAllowedUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.port !== "") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "" || host.includes(":") || host.startsWith("[") || IPV4.test(host)) return false;
  return (
    allowed.suffixes.some((s) => hostMatches(host, s)) ||
    allowed.hosts.some((h) => hostMatches(host, h))
  );
}
