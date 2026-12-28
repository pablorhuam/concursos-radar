export const USER_AGENT: string;
export const MAX_PER_RUN: number;
export const MAX_ATTEMPTS: number;
export const MAX_BYTES: number;
export const MAX_CHARS: number;
export function isAllowedUrl(raw: string, allowed?: { suffixes: string[]; hosts: string[] }): boolean;
export function isPublicHttpsUrl(raw: string): boolean;
export function isPrivateAddress(addr: string): boolean;
export type LookupList = Array<{ address: string; family: number }>;
export function guardedLookup(
  lookupImpl?: (host: string) => Promise<LookupList>,
): (host: string, options: unknown, callback?: (err: Error | null, address?: unknown, family?: number) => void) => void;
export function pinnedFetch(url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }, opts?: { lookupImpl?: (host: string) => Promise<LookupList> }): Promise<Response>;
export function documentKey(url: string): string;
export function needsExtraction(e: { extracaoStatus?: string; extracaoTentativas?: number }): boolean;
export function selectCandidates(
  candidates: { urlOriginal: string; coletadoEm?: string }[],
  published: { urlOriginal: string; coletadoEm?: string; extracaoStatus?: string; extracaoTentativas?: number }[],
  limit?: number,
): { key: string; url: string; attempts: number; coletadoEm: string }[];
export function robotsAllows(robotsTxt: string, path: string, token?: string): boolean;
export function htmlToText(html: string): string;
export function pdfToText(buf: Buffer): { text?: string; error?: string };
export function fetchDocument(
  url: string,
  opts?: {
    fetchImpl?: typeof fetch;
    robotsCache?: Map<string, unknown>;
    allowed?: { suffixes: string[]; hosts: string[] };
    publicHttps?: boolean;
    resolveImpl?: (host: string) => Promise<{ address: string; family?: number }[]>;
  },
): Promise<{ text?: string; reason?: string }>;
export function run(opts: {
  candidatesFile: string;
  outDir: string;
  publishedFile?: string;
  fetchImpl?: typeof fetch;
  allowed?: { suffixes: string[]; hosts: string[] };
}): Promise<{ id: string; url: string; status: string; bytes: number; reason: string }[]>;
