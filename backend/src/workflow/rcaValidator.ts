// RCA validation — the gate that protects the CLOSED state.
// Returns a structured result so the API layer can produce a useful 422.

import type { RcaInput } from "../types.js";

export type Validation = { ok: true } | { ok: false; reason: string };

export class RcaValidator {
  static validate(rca: RcaInput | undefined | null): Validation {
    if (!rca) return { ok: false, reason: "RCA payload is required to CLOSE an incident" };

    if (!(rca.startTime instanceof Date) || isNaN(rca.startTime.getTime()))
      return { ok: false, reason: "startTime must be a valid date" };
    if (!(rca.endTime instanceof Date) || isNaN(rca.endTime.getTime()))
      return { ok: false, reason: "endTime must be a valid date" };
    if (rca.endTime.getTime() <= rca.startTime.getTime())
      return { ok: false, reason: "endTime must be strictly after startTime" };
    if (rca.endTime.getTime() > Date.now() + 60_000)
      return { ok: false, reason: "endTime cannot be in the future" };

    if (!rca.rootCauseCategory?.trim())
      return { ok: false, reason: "rootCauseCategory is required" };

    if (!rca.fixApplied || rca.fixApplied.trim().length < 10)
      return { ok: false, reason: "fixApplied must be at least 10 characters" };

    if (!rca.preventionSteps || rca.preventionSteps.trim().length < 10)
      return { ok: false, reason: "preventionSteps must be at least 10 characters" };

    return { ok: true };
  }
}
