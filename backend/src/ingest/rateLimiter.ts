// Token-bucket rate limiter. Two layers in IMS:
//   1. Per-IP @fastify/rate-limit on the HTTP handler.
//   2. Global token bucket guarding the in-memory ring buffer (this file).
//
// The global limiter is the "circuit breaker" that protects the queue/DB from
// genuinely pathological traffic; per-IP limit prevents single bad actors.

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
  ) {
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }

  /** Try to consume `n` tokens. Returns true on success, false if rate-limited. */
  tryConsume(n = 1): boolean {
    this.refill();
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = (now - this.lastRefill) / 1000;
    if (elapsed <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
    this.lastRefill = now;
  }

  get available(): number {
    this.refill();
    return Math.floor(this.tokens);
  }
}
