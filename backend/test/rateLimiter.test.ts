import { describe, it, expect } from "vitest";
import { TokenBucket } from "../src/ingest/rateLimiter.js";

describe("TokenBucket", () => {
  it("allows up to capacity, then refuses", () => {
    const tb = new TokenBucket(5, 0); // no refill, easy assertion
    for (let i = 0; i < 5; i++) expect(tb.tryConsume()).toBe(true);
    expect(tb.tryConsume()).toBe(false);
  });

  it("refills over time at the configured rate", async () => {
    const tb = new TokenBucket(2, 100); // 100 tokens/sec
    expect(tb.tryConsume()).toBe(true);
    expect(tb.tryConsume()).toBe(true);
    expect(tb.tryConsume()).toBe(false);
    await new Promise((r) => setTimeout(r, 50)); // ~5 tokens later
    expect(tb.tryConsume()).toBe(true);
  });

  it("does not exceed capacity even after long idle", async () => {
    const tb = new TokenBucket(3, 1000);
    await new Promise((r) => setTimeout(r, 100));
    expect(tb.available).toBeLessThanOrEqual(3);
  });
});
