import { describe, it, expect } from "vitest";
import { RcaValidator } from "../src/workflow/rcaValidator.js";

const ok = {
  startTime: new Date("2024-01-01T00:00:00Z"),
  endTime: new Date("2024-01-01T00:05:00Z"),
  rootCauseCategory: "DB_CONNECTION_EXHAUSTION",
  fixApplied: "Increased the connection pool size from 20 to 200.",
  preventionSteps: "Added Grafana alert at 80% pool utilization.",
};

describe("RcaValidator", () => {
  it("accepts a fully populated, valid RCA", () => {
    expect(RcaValidator.validate(ok).ok).toBe(true);
  });

  it("rejects undefined", () => {
    const r = RcaValidator.validate(undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/required/i);
  });

  it("rejects missing fixApplied", () => {
    const r = RcaValidator.validate({ ...ok, fixApplied: "" });
    expect(r.ok).toBe(false);
  });

  it("rejects too-short fixApplied", () => {
    const r = RcaValidator.validate({ ...ok, fixApplied: "n/a" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/fixApplied/);
  });

  it("rejects too-short preventionSteps", () => {
    const r = RcaValidator.validate({ ...ok, preventionSteps: "soon" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/preventionSteps/);
  });

  it("rejects empty rootCauseCategory", () => {
    const r = RcaValidator.validate({ ...ok, rootCauseCategory: "  " });
    expect(r.ok).toBe(false);
  });

  it("rejects when endTime <= startTime", () => {
    const r = RcaValidator.validate({
      ...ok,
      endTime: new Date(ok.startTime.getTime() - 1000),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/endTime/);
  });

  it("rejects when endTime is in the future", () => {
    const future = new Date(Date.now() + 24 * 3600 * 1000);
    const r = RcaValidator.validate({ ...ok, startTime: new Date(), endTime: future });
    expect(r.ok).toBe(false);
  });

  it("rejects invalid date objects", () => {
    const r = RcaValidator.validate({ ...ok, startTime: new Date("not a date") });
    expect(r.ok).toBe(false);
  });
});
