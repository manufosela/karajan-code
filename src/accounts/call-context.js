import { AsyncLocalStorage } from "node:async_hooks";

/**
 * HU-4623: what one agent call carries along without a parameter. The usage record opens it with the call's
 * role and model; the agent reads them to ask the rescue rules, and sets `rescue` when the call ran on the key.
 * @type {AsyncLocalStorage<{role?: string, model?: string, rescue?: boolean}>}
 */
export const callContext = new AsyncLocalStorage();
