import { logEvent } from "./config.mjs";

export const meter = (key, purpose, wave) => ({ runtime, model, usage }) => {
    logEvent("agent.service", { key, purpose, wave, runtime, model, measured: !!usage, ...usage });
};
