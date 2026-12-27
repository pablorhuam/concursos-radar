export interface RetryOptions {
  attempts: number;
  baseMs: number;
  sleep: (ms: number) => Promise<void>;
}

export const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Run fn up to `attempts` times with exponential backoff (baseMs, 2x, 4x...). Rethrows the last error. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= opts.attempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      last = err;
      if (attempt < opts.attempts) await opts.sleep(opts.baseMs * 2 ** (attempt - 1));
    }
  }
  throw last;
}
