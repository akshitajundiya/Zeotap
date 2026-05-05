// Sliding-window debouncer keyed by componentId.
//
// Requirement: "If 100 signals arrive for the same Component ID within 10s,
// only one Work Item should be created, while all 100 are linked to it."
//
// Implementation:
//   - Per-component sliding-window count is maintained in Redis using a sorted set
//     of receivedAt timestamps. We trim entries older than the window on every check.
//   - We also keep an "active incident id" key for that component, with a TTL of the
//     window. As long as the active key exists, every new signal is *linked* to
//     that incident rather than spawning a new one.
//
// This gives us:
//   • atomic, lock-free debouncing (uses Redis MULTI)
//   • survives process restarts
//   • independent windows per component

import type Redis from "ioredis";
import { config } from "../config.js";

export interface DebounceDecision {
  /** existing incidentId to link to, or null to indicate "create a new one" */
  incidentId: string | null;
  /** count of signals seen for this component in the current window (after this signal) */
  windowCount: number;
}

export class Debouncer {
  constructor(private readonly redis: Redis) {}

  private windowKey(componentId: string): string {
    return `ims:dbnc:win:${componentId}`;
  }
  private activeKey(componentId: string): string {
    return `ims:dbnc:active:${componentId}`;
  }

  /**
   * Record a signal occurrence and decide whether it should create or link.
   * Caller passes the timestamp so tests can be deterministic.
   */
  async observe(componentId: string, ts: number): Promise<DebounceDecision> {
    const winKey = this.windowKey(componentId);
    const actKey = this.activeKey(componentId);
    const cutoff = ts - config.DEBOUNCE_WINDOW_MS;
    const windowSec = Math.ceil(config.DEBOUNCE_WINDOW_MS / 1000);

    // Pipeline: trim window, add this entry, count, peek active.
    const member = `${ts}:${Math.random().toString(36).slice(2, 8)}`;
    const pipe = this.redis.multi();
    pipe.zremrangebyscore(winKey, 0, cutoff);
    pipe.zadd(winKey, ts, member);
    pipe.expire(winKey, windowSec * 2);
    pipe.zcard(winKey);
    pipe.get(actKey);
    const res = await pipe.exec();
    if (!res) throw new Error("redis pipeline failed");

    const windowCount = Number(res[3]?.[1] ?? 0);
    const activeId = (res[4]?.[1] as string | null) ?? null;
    return { incidentId: activeId, windowCount };
  }

  /** Bind a brand-new incident to its component for the duration of the debounce window. */
  async bindActive(componentId: string, incidentId: string): Promise<void> {
    const ttl = Math.ceil(config.DEBOUNCE_WINDOW_MS / 1000);
    await this.redis.set(this.activeKey(componentId), incidentId, "EX", ttl);
  }

  /** Refresh the binding TTL — called every time a signal links to an existing incident. */
  async refreshActive(componentId: string): Promise<void> {
    const ttl = Math.ceil(config.DEBOUNCE_WINDOW_MS / 1000);
    await this.redis.expire(this.activeKey(componentId), ttl);
  }

  /** Called when an incident moves to RESOLVED/CLOSED — drop the active binding. */
  async clearActive(componentId: string): Promise<void> {
    await this.redis.del(this.activeKey(componentId));
  }
}
