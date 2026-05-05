// State pattern for the Incident lifecycle.
//
//   OPEN  ──ack──►  INVESTIGATING  ──fix──►  RESOLVED  ──close+RCA──►  CLOSED
//                          │                              ▲
//                          └────────reopen────────────────┘  (illegal: from CLOSED)
//
// Each state class encapsulates:
//   • which transitions it allows
//   • side effects that should fire on entry/exit (e.g. compute MTTR on RESOLVED→CLOSED)
//   • RCA gating (only the CLOSED state requires & validates the RCA payload)
//
// The transition() pure function is the public API; persistence is handled by
// the caller after the new state is computed (keeps state classes side-effect-free
// w.r.t. the DB so they're trivially testable).

import type { IncidentState } from "../types.js";
import type { RcaInput } from "../types.js";
import { RcaValidator } from "./rcaValidator.js";

export interface IncidentLike {
  state: IncidentState;
  firstSeenAt: Date;
  resolvedAt: Date | null;
  closedAt: Date | null;
  mttrSeconds: number | null;
}

export interface TransitionResult {
  state: IncidentState;
  resolvedAt: Date | null;
  closedAt: Date | null;
  mttrSeconds: number | null;
}

export class IllegalTransitionError extends Error {
  constructor(from: IncidentState, to: IncidentState) {
    super(`illegal transition: ${from} → ${to}`);
    this.name = "IllegalTransitionError";
  }
}

export class RcaRequiredError extends Error {
  constructor(reason: string) {
    super(`RCA validation failed: ${reason}`);
    this.name = "RcaRequiredError";
  }
}

abstract class State {
  abstract readonly name: IncidentState;
  abstract transition(incident: IncidentLike, to: IncidentState, rca?: RcaInput): TransitionResult;

  protected illegal(to: IncidentState): never {
    throw new IllegalTransitionError(this.name, to);
  }
}

class OpenState extends State {
  readonly name: IncidentState = "OPEN";
  transition(_inc: IncidentLike, to: IncidentState): TransitionResult {
    if (to === "INVESTIGATING") return base("INVESTIGATING");
    if (to === "RESOLVED") return resolveNow();      // allow short-circuit "auto-resolved"
    this.illegal(to);
  }
}

class InvestigatingState extends State {
  readonly name: IncidentState = "INVESTIGATING";
  transition(_inc: IncidentLike, to: IncidentState): TransitionResult {
    if (to === "RESOLVED") return resolveNow();
    if (to === "OPEN") return base("OPEN"); // reopen back to triage
    this.illegal(to);
  }
}

class ResolvedState extends State {
  readonly name: IncidentState = "RESOLVED";
  transition(inc: IncidentLike, to: IncidentState, rca?: RcaInput): TransitionResult {
    if (to === "INVESTIGATING") {
      // reopen: clear resolvedAt
      return { state: "INVESTIGATING", resolvedAt: null, closedAt: null, mttrSeconds: null };
    }
    if (to === "CLOSED") {
      // RCA gate
      const validation = RcaValidator.validate(rca);
      if (!validation.ok) throw new RcaRequiredError(validation.reason);

      const now = new Date();
      // MTTR = closedAt - firstSeenAt — measures full incident duration to remediation.
      const mttrSeconds = Math.max(
        0,
        Math.floor((now.getTime() - inc.firstSeenAt.getTime()) / 1000),
      );
      return {
        state: "CLOSED",
        resolvedAt: inc.resolvedAt ?? now,
        closedAt: now,
        mttrSeconds,
      };
    }
    this.illegal(to);
  }
}

class ClosedState extends State {
  readonly name: IncidentState = "CLOSED";
  transition(_inc: IncidentLike, to: IncidentState): TransitionResult {
    // CLOSED is terminal. Real systems sometimes allow "reopen" — we forbid it
    // to preserve MTTR audit integrity. Operators must create a new incident.
    this.illegal(to);
  }
}

const STATES: Record<IncidentState, State> = {
  OPEN: new OpenState(),
  INVESTIGATING: new InvestigatingState(),
  RESOLVED: new ResolvedState(),
  CLOSED: new ClosedState(),
};

function base(state: IncidentState): TransitionResult {
  return { state, resolvedAt: null, closedAt: null, mttrSeconds: null };
}

function resolveNow(): TransitionResult {
  return { state: "RESOLVED", resolvedAt: new Date(), closedAt: null, mttrSeconds: null };
}

/** Pure function — caller persists the result. */
export function transition(
  incident: IncidentLike,
  to: IncidentState,
  rca?: RcaInput,
): TransitionResult {
  const current = STATES[incident.state];
  return current.transition(incident, to, rca);
}

export const STATE_REGISTRY = STATES;
