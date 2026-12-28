export const SEARCH_FIELDS: string[];
export const MAX_SEARCH_PER_RUN: number;
export const MAX_SEARCH_ATTEMPTS: number;
export interface SearchTarget {
  key: string;
  url: string;
  orgao: string;
  titulo: string;
  missing: string[];
}
export function documentKey(url: string): string;
export function sanitize(v: unknown, max?: number): string;
export function selectTargets(
  input: { published?: Record<string, any>[]; candidates?: Record<string, any>[]; rawKeys?: Map<string, any> }, // eslint-disable-line @typescript-eslint/no-explicit-any
  limit?: number,
): SearchTarget[];
export function renderTarget(t: { titulo?: string; orgao?: string; url?: string; missing?: string[] }): string;
