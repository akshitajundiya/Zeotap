// Strategy pattern for alert dispatch.
//
// We pick an AlertStrategy based on (severity, componentType). Each strategy is a
// thin wrapper over an outbound channel. In a real deployment they'd hit PagerDuty,
// Slack, email, SMS, etc — here we log them and persist the dispatch on the
// Incident.alertsDispatched JSON column so the dashboard can show "alert sent".
//
// Adding a new channel = adding a new class + adjusting the factory rules.

import { logger } from "../logger.js";
import type { ComponentType, Severity } from "../types.js";

export interface AlertContext {
  incidentId: string;
  componentId: string;
  componentType: ComponentType;
  severity: Severity;
  title: string;
  signalCount: number;
}

export interface AlertOutcome {
  channel: string;
  dispatchedAt: string;
  meta?: Record<string, unknown>;
}

export interface AlertStrategy {
  readonly channel: string;
  dispatch(ctx: AlertContext): Promise<AlertOutcome>;
}

class PagerDutyStrategy implements AlertStrategy {
  readonly channel = "pagerduty";
  async dispatch(ctx: AlertContext): Promise<AlertOutcome> {
    // would POST to /v2/enqueue — simulated here
    logger.warn({ ctx }, "[ALERT:PAGERDUTY] paging on-call");
    return { channel: this.channel, dispatchedAt: new Date().toISOString(), meta: { paged: true } };
  }
}

class SlackStrategy implements AlertStrategy {
  readonly channel = "slack";
  async dispatch(ctx: AlertContext): Promise<AlertOutcome> {
    logger.warn({ ctx }, "[ALERT:SLACK] posting to #incidents");
    return { channel: this.channel, dispatchedAt: new Date().toISOString() };
  }
}

class EmailStrategy implements AlertStrategy {
  readonly channel = "email";
  async dispatch(ctx: AlertContext): Promise<AlertOutcome> {
    logger.info({ ctx }, "[ALERT:EMAIL] sending digest email");
    return { channel: this.channel, dispatchedAt: new Date().toISOString() };
  }
}

class SilentStrategy implements AlertStrategy {
  readonly channel = "silent";
  async dispatch(ctx: AlertContext): Promise<AlertOutcome> {
    return { channel: this.channel, dispatchedAt: new Date().toISOString() };
  }
}

const REGISTRY = {
  pagerduty: new PagerDutyStrategy(),
  slack: new SlackStrategy(),
  email: new EmailStrategy(),
  silent: new SilentStrategy(),
} satisfies Record<string, AlertStrategy>;

/**
 * Factory: returns the *list* of strategies that should fire for the given context.
 * Routing rules (intentionally simple — easy to externalize to a config table):
 *   • P0  → PagerDuty + Slack            (page on-call, broadcast)
 *   • P1  → Slack + Email                (broadcast + paper trail)
 *   • RDBMS or NOSQL on P2 → Slack       (any data-tier issue is broadcast)
 *   • P2  → Email
 *   • P3  → Silent (still recorded, no notification)
 */
export class AlertRouter {
  static route(ctx: AlertContext): AlertStrategy[] {
    if (ctx.severity === "P0") return [REGISTRY.pagerduty, REGISTRY.slack];
    if (ctx.severity === "P1") return [REGISTRY.slack, REGISTRY.email];
    if (ctx.severity === "P2") {
      if (ctx.componentType === "RDBMS" || ctx.componentType === "NOSQL")
        return [REGISTRY.slack];
      return [REGISTRY.email];
    }
    return [REGISTRY.silent];
  }

  static async dispatchAll(ctx: AlertContext): Promise<AlertOutcome[]> {
    const strategies = AlertRouter.route(ctx);
    const results = await Promise.allSettled(strategies.map((s) => s.dispatch(ctx)));
    return results
      .filter((r): r is PromiseFulfilledResult<AlertOutcome> => r.status === "fulfilled")
      .map((r) => r.value);
  }
}
