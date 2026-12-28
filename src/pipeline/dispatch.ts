import type { SecretReader } from "./ports.js";

export type DispatchResult =
  | { status: "dispatched" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string };

export interface DispatchOptions {
  /** SSM parameter NAME (never the token). Undefined or empty disables dispatch. */
  tokenParamName: string | undefined;
  /** owner/repo of the repository that holds collect-headless.yml. */
  repository: string;
  ref?: string;
  /** workflow_dispatch inputs (strings only), e.g. the bucket and function the workflow must use. */
  inputs?: Record<string, string>;
  secrets: SecretReader;
  fetchImpl?: typeof fetch;
}

const WORKFLOW_FILE = "collect-headless.yml";

/**
 * Trigger the GitHub workflow that runs the Kiro headless collector, via REST workflow_dispatch.
 * Without a configured parameter or a stored token the headless source is skipped (fallback),
 * which the pipeline records in meta.json. The token is only ever read from SSM at call time.
 */
export async function dispatchHeadlessWorkflow(opts: DispatchOptions): Promise<DispatchResult> {
  if (!opts.tokenParamName) return { status: "skipped", reason: "parametro de token nao configurado" };
  if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repository)) return { status: "skipped", reason: "repositorio invalido" };

  let token: string | null;
  try {
    token = await opts.secrets.getSecret(opts.tokenParamName);
  } catch {
    return { status: "failed", reason: "falha ao ler o parametro do token" };
  }
  if (!token) return { status: "skipped", reason: "token ausente no parametro" };

  const f = opts.fetchImpl ?? fetch;
  try {
    const res = await f(`https://api.github.com/repos/${opts.repository}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "concursos-radar/1.0 (+https://github.com/pablorhuam/concursos-radar)",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: opts.ref ?? "main", ...(opts.inputs ? { inputs: opts.inputs } : {}) }),
    });
    // workflow_dispatch answers 204 No Content on success.
    if (res.status === 204) return { status: "dispatched" };
    return { status: "failed", reason: `GitHub respondeu HTTP ${res.status}` };
  } catch {
    return { status: "failed", reason: "falha de rede ao chamar o GitHub" };
  }
}
