// Redis — hot-path dashboard cache + BullMQ queue backing store + pub/sub fan-out.
import Redis from "ioredis";
import { config } from "../config.js";
import { logger } from "../logger.js";

// BullMQ requires maxRetriesPerRequest:null on its connection.
function newClient(label: string, opts: { bullCompat?: boolean } = {}): Redis {
  const r = new Redis(config.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: opts.bullCompat ? null : 3,
    enableReadyCheck: true,
    reconnectOnError: () => 2,
  });
  r.on("error", (err) => logger.error({ label, err: err.message }, "redis error"));
  r.on("connect", () => logger.info({ label }, "redis connected"));
  return r;
}

// Three logical clients: app cache, queue, pub/sub publisher, pub/sub subscriber.
export const redis = newClient("app");
export const redisQueue = newClient("queue", { bullCompat: true });
export const redisPub = newClient("pub");
export const redisSub = newClient("sub");

// Dashboard hot-cache keys.
export const DASH_KEY = "ims:dashboard:state";
export const TICKER_KEY = "ims:metrics:throughput";
export const PUBSUB_INCIDENT = "ims:incident:update";
