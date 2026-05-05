import { describe, it, expect } from "vitest";
import {
  transition,
  IllegalTransitionError,
  RcaRequiredError,
  type IncidentLike,
} from "../src/workflow/states.js";

const baseIncident = (overrides: Partial<IncidentLike> = {}): IncidentLike => ({
  state: "OPEN",
  firstSeenAt: new Date(Date.now() - 60_000),
  resolvedAt: null,
  closedAt: null,
  mttrSeconds: null,
  ...overrides,
});

const goodRca = {
  startTime: new Date(Date.now() - 60_000),
  endTime: new Date(),
  rootCauseCategory: "CONFIG",
  fixApplied: "Reverted bad config change.",
  preventionSteps: "Added pre-merge config diff review step.",
};

describe("Incident state machine", () => {
  it("OPEN → INVESTIGATING is allowed", () => {
    const r = transition(baseIncident(), "INVESTIGATING");
    expect(r.state).toBe("INVESTIGATING");
  });

  it("OPEN → RESOLVED is allowed (auto-resolve shortcut)", () => {
    const r = transition(baseIncident(), "RESOLVED");
    expect(r.state).toBe("RESOLVED");
    expect(r.resolvedAt).toBeInstanceOf(Date);
  });

  it("OPEN → CLOSED is forbidden (must go via RESOLVED)", () => {
    expect(() => transition(baseIncident(), "CLOSED", goodRca)).toThrow(IllegalTransitionError);
  });

  it("INVESTIGATING → RESOLVED is allowed", () => {
    const r = transition(baseIncident({ state: "INVESTIGATING" }), "RESOLVED");
    expect(r.state).toBe("RESOLVED");
  });

  it("INVESTIGATING → OPEN re-opens to triage", () => {
    const r = transition(baseIncident({ state: "INVESTIGATING" }), "OPEN");
    expect(r.state).toBe("OPEN");
  });

  it("RESOLVED → CLOSED requires a valid RCA", () => {
    expect(() => transition(baseIncident({ state: "RESOLVED" }), "CLOSED")).toThrow(
      RcaRequiredError,
    );
    expect(() =>
      transition(baseIncident({ state: "RESOLVED" }), "CLOSED", { ...goodRca, fixApplied: "" }),
    ).toThrow(RcaRequiredError);
  });

  it("RESOLVED → CLOSED computes MTTR from firstSeenAt", () => {
    const firstSeenAt = new Date(Date.now() - 600_000); // 10 min ago
    const r = transition(
      baseIncident({ state: "RESOLVED", firstSeenAt, resolvedAt: new Date() }),
      "CLOSED",
      goodRca,
    );
    expect(r.state).toBe("CLOSED");
    expect(r.mttrSeconds).toBeGreaterThanOrEqual(599);
    expect(r.mttrSeconds).toBeLessThanOrEqual(601);
    expect(r.closedAt).toBeInstanceOf(Date);
  });

  it("RESOLVED → INVESTIGATING reopens & clears resolvedAt", () => {
    const r = transition(
      baseIncident({ state: "RESOLVED", resolvedAt: new Date() }),
      "INVESTIGATING",
    );
    expect(r.state).toBe("INVESTIGATING");
    expect(r.resolvedAt).toBeNull();
  });

  it("CLOSED is terminal", () => {
    expect(() => transition(baseIncident({ state: "CLOSED" }), "INVESTIGATING")).toThrow(
      IllegalTransitionError,
    );
    expect(() => transition(baseIncident({ state: "CLOSED" }), "RESOLVED")).toThrow(
      IllegalTransitionError,
    );
  });
});
