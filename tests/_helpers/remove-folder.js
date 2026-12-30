import fs from "node:fs";

const retryable = new Set(["ENOTEMPTY", "EBUSY", "EPERM"]);
const sleeper = new Int32Array(new SharedArrayBuffer(4));

export function removeFolder(dir, { timeoutMs = 30_000, delayMs = 100, rm = fs.rmSync, warn = console.warn } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      // rmSync's maxRetries can retry rmdir on ENOTEMPTY without emptying the folder again.
      rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!retryable.has(error.code)) throw error;
      const remaining = timeoutMs - (Date.now() - start);
      if (remaining <= 0) {
        warn(`Could not remove ${dir} after ${timeoutMs} ms: ${error.code}`);
        return;
      }
      Atomics.wait(sleeper, 0, 0, Math.min(delayMs, remaining));
    }
  }
}
