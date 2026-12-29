import { describe, expect, it, vi } from "vitest";
import { buildDirectEmitter } from "../../src/mcp/shared-helpers.js";

describe("buildDirectEmitter best-effort sendLoggingMessage (HU-6295)", () => {
  it.each([
    ["rejected promise", () => Promise.reject(new Error("gone"))],
    ["sync throw", () => { throw new Error("fail"); }]
  ])("%s logs to runLog and leaves no unhandledRejection", async (_label, impl) => {
    const rejections = [];
    const onRejection = (r) => rejections.push(r);
    const runLog = { logEvent: vi.fn() };
    const emitter = buildDirectEmitter({ sendLoggingMessage: impl }, runLog);
    process.on("unhandledRejection", onRejection);
    try {
      expect(() => emitter.emit("progress", { type: "agent:stall", message: "stalled" })).not.toThrow();
      await new Promise((r) => setImmediate(r));
      expect(runLog.logEvent).toHaveBeenCalledWith({ type: "agent:stall", message: "stalled" });
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});
