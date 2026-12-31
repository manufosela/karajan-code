import { describe, expect, it } from "vitest";
import { backupAtLimit, backupMayRun, callLimits, timeoutOf, whyGone } from "../../src/agents/call-limits.js";
import { outOfQuota, takesOver } from "../../src/review/reviewer-backups.js";

describe("HU-6350 one-shot limit helpers", () => {
  it("clamps positive limits to the range supported by Node timers", () => {
    expect(callLimits({ session: { max_agent_silence_minutes: 1e100, max_iteration_minutes: 1e-100 } }))
      .toEqual({ silenceTimeoutMs: 2 ** 31 - 1, timeoutMs: 1 });
    expect(callLimits({ session: { max_agent_silence_minutes: 1e-100, max_iteration_minutes: 1e100 } }))
      .toEqual({ silenceTimeoutMs: 1, timeoutMs: 2 ** 31 - 1 });
  });
  it("converts configured minute limits to milliseconds", () => {
    expect(callLimits({ session: { max_agent_silence_minutes: 2, max_iteration_minutes: 7 } }))
      .toEqual({ silenceTimeoutMs: 120000, timeoutMs: 420000 });
  });

  it.each([undefined, 0, -1, "2", NaN, Infinity])("defaults invalid limits independently: %s", (invalid) => {
    expect(callLimits({ session: { max_agent_silence_minutes: invalid, max_iteration_minutes: 3 } }))
      .toEqual({ silenceTimeoutMs: 1200000, timeoutMs: 180000 });
    expect(callLimits({ session: { max_agent_silence_minutes: 2, max_iteration_minutes: invalid } }))
      .toEqual({ silenceTimeoutMs: 120000, timeoutMs: 1800000 });
  });

  it("describes a silence timeout and its duration", () => {
    const result = timeoutOf({ timedOut: true, stderr: "Process timed out after 120000ms without output" });
    expect(result).toEqual(expect.objectContaining({ timedOut: true, error: expect.stringMatching(/2.*minute.*without output/i) }));
  });

  it("describes a total timeout and its duration", () => {
    const result = timeoutOf({ timedOut: true, stderr: "Process timed out after 420000ms" });
    expect(result).toEqual(expect.objectContaining({ timedOut: true, error: expect.stringMatching(/7.*minute.*without finishing/i) }));
  });

  it("does not classify a completed call as timed out", () => {
    expect(timeoutOf({ timedOut: false, stderr: "MARKER_OUTPUT" })).toEqual({});
  });

  it("allows a backup after a timed-out agent and its children have stopped", () => {
    expect(backupMayRun({ timedOut: true, leftRunning: false })).toBe(true);
    expect(backupMayRun({ timedOut: true })).toBe(true);
  });

  it("does not start a backup while a timed-out agent or its children may still run", () => {
    expect(backupMayRun({ timedOut: true, leftRunning: true })).toBe(false);
  });

  it("does not treat a completed, failed, or missing result as a timeout", () => {
    expect(backupMayRun({ ok: true })).toBe(false);
    expect(backupMayRun({ ok: false, timedOut: false })).toBe(false);
    expect(backupMayRun(undefined)).toBe(false);
    expect(backupMayRun(null)).toBe(false);
  });

  it("hands a timeout to the next backup without classifying it as quota exhaustion", () => {
    const result = { ok: false, timedOut: true, error: "Timed out after 2 minutes without output" };
    expect(takesOver(result)).toBe(true);
    expect(outOfQuota(result)).toBe(false);
    expect(whyGone(result)).toMatch(/did not answer.*2.*minute/i);
    expect(whyGone(result)).not.toMatch(/quota|rate limit/i);
  });

  it("still hands quota failures to backups and leaves unrelated failures alone", () => {
    const quota = { ok: false, error: "You've hit your usage limit" };
    expect(takesOver(quota)).toBe(true);
    expect(whyGone(quota)).toMatch(/quota|rate limit/i);
    expect(takesOver({ ok: false, error: "MARKER_OTHER_ERROR" })).toBe(false);
    expect(takesOver({ ok: true, output: "MARKER_RESULT" })).toBe(false);
  });
});


describe("backupAtLimit (HU-6350)", () => {
  it("only skips a primary's last resort when that same provider timed out", () => {
    const tail = { provider: "codex", lastResort: true };
    const declared = { provider: "claude", fallback: tail };
    const timeout = { timedOut: true, leftRunning: false };
    expect(backupAtLimit(timeout, "codex", declared)).toBe(declared);
    expect(backupAtLimit(timeout, "claude", tail)).toBe(tail);
    expect(backupAtLimit(timeout, "codex", tail)).toBeNull();
    expect(backupAtLimit({ timedOut: true, leftRunning: true }, "claude", tail)).toBeNull();
    expect(backupAtLimit({ ok: false }, "claude", tail)).toBeNull();
    expect(backupAtLimit(timeout, "claude", null)).toBeNull();
  });
});
