// Exponential-backoff retry with full jitter (AWS-style).
// Used wherever a downstream write may fail transiently — DB, queue, etc.

export interface RetryOptions {
  attempts?: number;       // total attempts including the first
  baseMs?: number;         // initial delay
  maxMs?: number;          // cap per-attempt delay
  factor?: number;         // multiplicative factor
  shouldRetry?: (err: unknown) => boolean;
  onRetry?: (err: unknown, attempt: number, delay: number) => void;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const attempts = opts.attempts ?? 5;
  const baseMs = opts.baseMs ?? 50;
  const maxMs = opts.maxMs ?? 2000;
  const factor = opts.factor ?? 2;
  const shouldRetry = opts.shouldRetry ?? (() => true);

  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i === attempts - 1 || !shouldRetry(err)) break;
      const upper = Math.min(maxMs, baseMs * factor ** i);
      const delay = Math.floor(Math.random() * upper);
      opts.onRetry?.(err, i + 1, delay);
      await new Promise((res) => setTimeout(res, delay));
    }
  }
  throw lastErr;
}
