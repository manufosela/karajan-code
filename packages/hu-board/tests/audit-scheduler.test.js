// HU-5366 — the board audits its projects itself: one at a time, only when idle, full monthly, deterministic weekly.
import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditDue, createAuditTick, keptReports, runAudit, startAuditScheduler } from "../src/audit-scheduler.js";

const DAY = 24 * 60 * 60 * 1000, NOW = Date.parse("2026-12-05T10:00:00.000Z");
const ago = (days, mode) => ({ at: new Date(NOW - days * DAY).toISOString(), mode });
const log = { log: vi.fn(), warn: vi.fn() };
const tickWith = (byDir, deps = {}) => {
  const run = vi.fn(async () => 0);
  const tick = createAuditTick({ targets: () => Object.keys(byDir), reports: async (d) => byDir[d], run, now: () => NOW, load: () => 0.5, cpus: 4, log, ...deps });
  return { tick, run };
};

describe("auditDue", () => {
  it("is full without a full report in the last 30 days", () => {
    expect([auditDue([], NOW), auditDue([ago(1, "deterministic"), ago(31, "full")], NOW)]).toEqual(["full", "full"]);
  });
  it("is deterministic without any report in the last 7 days, and nothing otherwise", () => {
    expect([auditDue([ago(8, "full")], NOW), auditDue([ago(2, "security"), ago(20, "full")], NOW)]).toEqual(["deterministic", null]);
  });
});

describe("keptReports", () => {
  it("finds the full report kept beyond the newest 20: 25 deterministic ones after it schedule no full audit", async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "kj-sched-")), dir = join(projectDir, ".karajan", "audit-reports");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i <= 25; i += 1) writeFileSync(join(dir, `audit-2026-12-01T00-${String(i).padStart(2, "0")}.json`), JSON.stringify(ago(4, i === 0 ? "full" : "deterministic")));
    try { expect(auditDue(await keptReports(projectDir), NOW)).toBeNull(); } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });
  it("is empty without a reports dir", async () => expect(await keptReports(join(tmpdir(), "kj-none-5366"))).toEqual([]));
});

describe("createAuditTick", () => {
  it("runs one audit, for the first due project only", async () => {
    const { tick, run } = tickWith({ "/a": [ago(1, "full")], "/b": [ago(8, "full")], "/c": [] });
    await tick(); expect(run.mock.calls).toEqual([["/b", "deterministic", expect.any(AbortSignal)]]);
  });
  it("skips a tick while an audit runs", async () => {
    let finish;
    const run = vi.fn(() => new Promise((r) => { finish = r; }));
    const { tick } = tickWith({ "/a": [] }, { run });
    const first = tick(); await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    tick(); finish(0); await first; expect(run).toHaveBeenCalledTimes(1);
  });
  it("skips the tick when the load is half the CPUs or more", async () => {
    const { tick, run } = tickWith({ "/a": [] }, { load: () => 2 }); await tick(); expect(run).not.toHaveBeenCalled();
  });
  it.each([["a read error", () => Promise.reject(new Error("bad json"))], ["a null read", async () => null]])("skips a project whose reports cannot be read (%s), warning once, and audits the next", async (_, bad) => {
    const warn = vi.fn(), reports = async (d) => (d === "/a" ? bad() : []);
    const { tick, run } = tickWith({ "/a": [], "/b": [] }, { reports, log: { log: vi.fn(), warn } });
    for (let i = 0; i < 2; i += 1) await tick();
    expect([run.mock.calls.map(([d]) => d), warn.mock.calls.length]).toEqual([["/b", "/b"], 1]);
  });
  it("rests a project whose audit failed for 24 h and visits the projects in rotation", async () => {
    let now = NOW; const run = vi.fn(async (d) => (d === "/a" ? 1 : 0));
    const { tick } = tickWith({ "/a": [], "/b": [], "/c": [] }, { run, now: () => now });
    for (let i = 0; i < 6; i += 1) { if (i === 4) now += DAY + 1; await tick(); }
    expect(run.mock.calls.map(([d]) => d)).toEqual(["/a", "/b", "/c", "/b", "/c", "/a"]);
  });
  it.skipIf(process.platform === "win32")("its runner, runAudit, kills the whole process group of an audit past its timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-run-")), cli = join(dir, "cli.cjs"), sleep = 'setInterval(() => {}, 1e3)';
    writeFileSync(cli, `require("fs").writeFileSync("pid", String(require("child_process").spawn(process.execPath, ["-e", "${sleep}"], { stdio: "ignore" }).pid)); ${sleep};`);
    expect(await runAudit(dir, "full", undefined, 1000, cli)).toBe("SIGTERM");
    const pid = Number(readFileSync(join(dir, "pid"), "utf8")); rmSync(dir, { recursive: true, force: true });
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });
});

describe("startAuditScheduler", () => {
  it("is off with KJ_AUDIT_SCHEDULE=off in any case, and under the test runner", () => {
    for (const env of [{ KJ_AUDIT_SCHEDULE: "OFF" }, { VITEST: "true" }]) {
      const targets = vi.fn(() => []);
      startAuditScheduler({ env, targets, log })();
      expect(targets).not.toHaveBeenCalled();
    }
  });
  it("its stop cancels the audit in flight and starts no other", async () => {
    const run = vi.fn((d, m, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
    const stop = startAuditScheduler({ env: {}, targets: () => ["/a", "/b"], reports: async () => [], run, load: () => 0, cpus: 4, log });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    stop(); await new Promise((r) => setTimeout(r, 10));
    expect([run.mock.calls[0][2].aborted, run.mock.calls.length]).toEqual([true, 1]);
  });
  it("a stop while the reports are being read starts no audit", async () => {
    let found; const run = vi.fn(async () => 0);
    const stop = startAuditScheduler({ env: {}, targets: () => ["/a"], reports: () => new Promise((r) => { found = r; }), run, load: () => 0, cpus: 4, log });
    await vi.waitFor(() => expect(found).toBeTypeOf("function"));
    stop(); found([]); await new Promise((r) => setTimeout(r, 10));
    expect(run).not.toHaveBeenCalled();
  });
  it("ticks at start when on", async () => {
    const targets = vi.fn(() => []);
    startAuditScheduler({ env: {}, targets, load: () => 0, log })();
    await vi.waitFor(() => expect(targets).toHaveBeenCalled());
  });
});
