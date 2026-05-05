// Shared types and zod validation schemas. Single source of truth for the wire contract.
import { z } from "zod";

export const ComponentTypeSchema = z.enum([
  "API",
  "MCP_HOST",
  "CACHE",
  "QUEUE",
  "RDBMS",
  "NOSQL",
]);
export type ComponentType = z.infer<typeof ComponentTypeSchema>;

export const SeveritySchema = z.enum(["P0", "P1", "P2", "P3"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const IncidentStateSchema = z.enum(["OPEN", "INVESTIGATING", "RESOLVED", "CLOSED"]);
export type IncidentState = z.infer<typeof IncidentStateSchema>;

// Wire-format of a single inbound signal.
export const SignalSchema = z.object({
  componentId: z.string().min(1).max(128),
  componentType: ComponentTypeSchema,
  severity: SeveritySchema,
  message: z.string().min(1).max(2048),
  // arbitrary payload — error stack traces, latency stats, host info, etc.
  payload: z.record(z.unknown()).optional().default({}),
  // origin client timestamp, ms since epoch — defaults to now
  timestamp: z.number().int().optional(),
});
export type Signal = z.infer<typeof SignalSchema>;

// Schema for batch ingestion — clients should batch when possible.
export const SignalBatchSchema = z.object({
  signals: z.array(SignalSchema).min(1).max(1000),
});

// RCA payload — *all* fields required for CLOSE.
export const RcaSchema = z.object({
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  rootCauseCategory: z.string().min(1).max(64),
  fixApplied: z.string().min(10).max(4096),
  preventionSteps: z.string().min(10).max(4096),
  authoredBy: z.string().max(128).optional(),
});
export type RcaInput = z.infer<typeof RcaSchema>;

// Allowed transition payload.
export const TransitionSchema = z.object({
  to: IncidentStateSchema,
  rca: RcaSchema.optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
});
export type TransitionInput = z.infer<typeof TransitionSchema>;
