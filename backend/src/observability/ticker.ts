// Throughput ticker — required by the spec: print Signals/sec to console every 5s.
// We compute the *delta* over the interval so the figure is real, not cumulative.

import { config } from "../config.js";
import { logger } from "../logger.js";
import { producer } from "../ingest/producer.js";
import { consumerStats } from "../workflow/consumer.js";

let lastIngest = 0;
let lastProcessed = 0;
let timer: NodeJS.Timeout | null = null;

export function startMetricsTicker(): void {
  if (timer) return;
  timer = setInterval(() => {
    const now = producer.stats.acceptedTotal;
    const proc = consumerStats.processedTotal;
    const sec = config.METRICS_INTERVAL_MS / 1000;
    const ingestRate = Math.round((now - lastIngest) / sec);
    const procRate = Math.round((proc - lastProcessed) / sec);
    lastIngest = now;
    lastProcessed = proc;

    logger.info(
      {
        in: `${ingestRate}/s`,
        out: `${procRate}/s`,
        bufFill: `${(producer.buffer.utilization * 100).toFixed(1)}%`,
        dropped: producer.buffer.dropped,
        rateLimited: producer.stats.rateLimitedTotal,
        flushFails: producer.stats.flushFailures,
        incidents: consumerStats.createdIncidents,
        linked: consumerStats.linkedSignals,
      },
      "throughput",
    );
  }, config.METRICS_INTERVAL_MS);
  timer.unref();
}

export function stopMetricsTicker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
