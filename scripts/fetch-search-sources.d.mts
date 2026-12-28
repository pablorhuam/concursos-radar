export const MAX_SOURCES_PER_EDITAL: number;
export const MAX_SOURCES_PER_RUN: number;
export function run(opts: {
  outDir: string;
  fetchImpl?: typeof fetch;
  resolveImpl?: (host: string) => Promise<{ address: string; family?: number }[]>;
}): Promise<{ key: string; url: string; status: string; bytes: number; reason: string }[]>;
