// Centralised, validated configuration. Fail fast on misconfiguration.
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  PG_URL: z.string().url().default("postgres://ims:ims_pw@localhost:5432/ims"),
  MONGO_URL: z.string().default("mongodb://localhost:27017/ims"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  INGEST_RATE_LIMIT_RPS: z.coerce.number().int().positive().default(12000),
  INGEST_BUFFER_MAX: z.coerce.number().int().positive().default(50000),
  DEBOUNCE_WINDOW_MS: z.coerce.number().int().positive().default(10000),
  DEBOUNCE_THRESHOLD: z.coerce.number().int().positive().default(100),
  METRICS_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  CORS_ORIGIN: z.string().default("*"),
});

export const config = envSchema.parse(process.env);
export type Config = typeof config;
