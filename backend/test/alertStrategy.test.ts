import { describe, it, expect } from "vitest";
import { AlertRouter } from "../src/workflow/alertStrategy.js";

const ctx = (overrides = {}) => ({
  incidentId: "x",
  componentId: "RDBMS_01",
  componentType: "RDBMS" as const,
  severity: "P0" as const,
  title: "DB down",
  signalCount: 1,
  ...overrides,
});

describe("AlertRouter (Strategy pattern)", () => {
  it("P0 routes to PagerDuty + Slack", () => {
    const channels = AlertRouter.route(ctx({ severity: "P0" })).map((s) => s.channel);
    expect(channels).toEqual(["pagerduty", "slack"]);
  });

  it("P1 routes to Slack + Email", () => {
    const channels = AlertRouter.route(ctx({ severity: "P1" })).map((s) => s.channel);
    expect(channels).toEqual(["slack", "email"]);
  });

  it("P2 on RDBMS upgrades to Slack-only", () => {
    const channels = AlertRouter.route(
      ctx({ severity: "P2", componentType: "RDBMS" }),
    ).map((s) => s.channel);
    expect(channels).toEqual(["slack"]);
  });

  it("P2 on a non-data tier goes to Email", () => {
    const channels = AlertRouter.route(
      ctx({ severity: "P2", componentType: "API" }),
    ).map((s) => s.channel);
    expect(channels).toEqual(["email"]);
  });

  it("P3 is silent", () => {
    const channels = AlertRouter.route(ctx({ severity: "P3" })).map((s) => s.channel);
    expect(channels).toEqual(["silent"]);
  });

  it("dispatchAll fires every routed strategy", async () => {
    const out = await AlertRouter.dispatchAll(ctx({ severity: "P0" }));
    expect(out).toHaveLength(2);
    expect(out.map((o) => o.channel).sort()).toEqual(["pagerduty", "slack"]);
  });
});
