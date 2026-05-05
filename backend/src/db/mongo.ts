// MongoDB — Data Lake (raw signal payloads, audit log, queryable).
import mongoose, { Schema } from "mongoose";
import { config } from "../config.js";
import { logger } from "../logger.js";

const RawSignalSchema = new Schema(
  {
    componentId: { type: String, required: true, index: true },
    componentType: { type: String, required: true, index: true },
    severity: { type: String, required: true, index: true },
    message: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    receivedAt: { type: Date, required: true, default: () => new Date(), index: true },
    incidentId: { type: String, default: null, index: true }, // back-link, set after correlation
    sourceIp: { type: String, default: null },
  },
  { collection: "raw_signals", timestamps: false },
);

// Compound index for the most common dashboard query: incident drill-down by time desc.
RawSignalSchema.index({ incidentId: 1, receivedAt: -1 });
// Compound index used by the debouncer fallback path & ad-hoc forensic queries.
RawSignalSchema.index({ componentId: 1, receivedAt: -1 });

export const RawSignal = mongoose.model("RawSignal", RawSignalSchema);

export async function connectMongo(): Promise<void> {
  await mongoose.connect(config.MONGO_URL, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 50,
  });
  logger.info("mongo connected");
}
