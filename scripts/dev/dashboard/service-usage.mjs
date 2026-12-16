import { randomUUID } from "node:crypto";
import { logEvent } from "./config.mjs";

export const meter = (key, purpose, wave, jobId, meta = {}) => ({ runtime, model, usage, ok }) => {
    logEvent("agent.service", { key, purpose, wave, jobId, runtime, model, ok, callId: randomUUID(), ...meta, measured: !!usage, ...usage });
};
