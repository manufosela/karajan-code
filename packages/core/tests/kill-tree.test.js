import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KILL_SIGNAL, killTree, newCall } from "../src/kill-tree.js";
import { runCommand } from "../src/process.js";

const alive = (pid) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return !/^[ZX]/.test(stat.split(") ").at(-1));
  } catch { return false; }
};

const script = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [file, mode, noisy] = process.argv.slice(1);
const record = (pid) => fs.appendFileSync(file, pid + '\\n');
record(process.pid);
const launch = () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: mode === 'session', stdio: 'inherit' });
  record(child.pid);
  return child;
};
if (mode === 'flood') setInterval(launch, 40);
else if (mode === 'replace') { const again = () => { const child = launch(); child.on('exit', again); setTimeout(() => child.kill(), 80); }; again(); }
else { launch(); if (mode === 'ended') process.exit(0); }
if (noisy === 'yes') setInterval(() => console.log('MARKER_OUTPUT'), 40);
setInterval(() => {}, 1000);
`;

describe.skipIf(process.platform !== "linux")("process tree limits (HU-6350)", () => {
  it("exports a kill signal and distinct call identities", () => {
    const first = newCall();
    const second = newCall();
    expect(KILL_SIGNAL).toBe("SIGKILL");
    expect(first.mark).not.toBe(second.mark);
    expect(first.startedAt).toBeGreaterThanOrEqual(0);
    expect(typeof killTree).toBe("function");
  });

  it.each(["flood", "replace", "session", "ended"])("kills the %s tree when either limit expires", async (mode) => {
    const outcomes = [];
    for (const limit of ["silence", "total"]) {
      const dir = mkdtempSync(join(tmpdir(), "kj-tree-test-"));
      const file = join(dir, "pids");
      let pids = [];
      try {
        const result = await runCommand(process.execPath, ["-e", script, file, mode, limit === "total" ? "yes" : "no"], limit === "total" ? { timeout: 700 } : { silenceTimeoutMs: 700 });
        pids = readFileSync(file, "utf8").trim().split("\n").map(Number);
        outcomes.push({ timedOut: result.timedOut, leftRunning: result.leftRunning, pids, alive: pids.filter(alive) });
      } finally {
        for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch { /* already stopped */ }
        rmSync(dir, { recursive: true, force: true });
      }
    }
    expect(outcomes).toHaveLength(2);
    expect(outcomes.every((outcome) => outcome.timedOut && !outcome.leftRunning && outcome.pids.length > 1 && outcome.alive.length === 0)).toBe(true);
  }, 20000);

  it("returns promptly and reports a detached orphan whose environment was cleared", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-tree-orphan-"));
    const file = join(dir, "pid");
    const parent = `const {spawn}=require("node:child_process"); const child=spawn("env",["-i","setsid",process.execPath,"-e",'require("node:fs").writeFileSync(process.argv[1],String(process.pid)); setInterval(()=>{},1000)',process.argv[1]],{stdio:"inherit"}); child.unref();`;
    let pid;
    try {
      const result = await runCommand(process.execPath, ["-e", parent, file], { timeout: 800 });
      pid = Number(readFileSync(file, "utf8"));
      expect(result.timedOut).toBe(true);
      expect(result.leftRunning).toBe(true);
      expect(alive(pid)).toBe(true);
    } finally {
      if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* already stopped */ }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 10000);

});

describe("Windows process tree cleanup (HU-6350)", () => {
  const command = 810001;
  const child = 810002;
  const grandchild = 810003;
  const orphan = 810004;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const systemRoot = process.env.SystemRoot;

  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
    vi.restoreAllMocks();
    vi.doUnmock("node:child_process");
    vi.resetModules();
  });

  const setup = async (snapshots, ended = true) => {
    vi.resetModules();
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    process.env.SystemRoot = "C:\\Windows";
    const now = process.uptime();
    const origin = Date.now() - now * 1000;
    const row = (pid, ppid, start, session = 1) => ({
      ProcessId: pid, ParentProcessId: ppid, SessionId: session,
      CreationDate: `/Date(${Math.round(origin + start * 1000)})/`,
    });
    const own = row(process.pid, 1, now - 100);
    const execFileSync = vi.fn(() => {
      const next = snapshots.length > 1 ? snapshots.shift() : snapshots[0];
      if (next instanceof Error) throw next;
      return JSON.stringify([own, ...next.map((args) => row(...args))]);
    });
    const spawnSync = vi.fn();
    vi.doMock("node:child_process", () => ({ execFileSync, spawnSync }));
    const signal = vi.spyOn(process, "kill").mockImplementation(() => true);
    const { killTree: killWindowsTree, newCall: newWindowsCall } = await import("../src/kill-tree.js");
    const call = { ...newWindowsCall(), startedAt: now - 10, ...(ended ? { endedAt: now - 5 } : {}) };
    const result = killWindowsTree({ pid: command, exitCode: ended ? 0 : null, signalCode: null }, call);
    return { result, signal, spawnSync, execFileSync, now };
  };

  it("kills an ended command's surviving child and descendants", async () => {
    const now = process.uptime();
    const { result, signal } = await setup([[[child, command, now - 7], [grandchild, child, now - 6]], []]);
    expect(result).toBe("");
    expect(signal).toHaveBeenCalledWith(child, "SIGTERM");
    expect(signal).toHaveBeenCalledWith(grandchild, "SIGTERM");
  });

  it("reports an uncertain orphan of an ended intermediate without killing it", async () => {
    const now = process.uptime();
    const { result, signal } = await setup([[[orphan, child, now - 6]]]);
    expect(result).toBe(`; it may have started these processes, which kj did not kill: ${orphan}`);
    expect(signal).not.toHaveBeenCalledWith(orphan, expect.anything());
  });

  it("does not kill a later process reusing the command pid or its child", async () => {
    const now = process.uptime();
    const { signal } = await setup([[[command, 1, now - 2], [child, command, now - 1]]]);
    expect(signal).not.toHaveBeenCalledWith(command, expect.anything());
    expect(signal).not.toHaveBeenCalledWith(child, expect.anything());
  });

  it("does not kill an older orphan whose parent pid belongs to the command, even on a later listing", async () => {
    const now = process.uptime();
    const { signal, execFileSync } = await setup([
      [[child, command, now - 7], [orphan, child, now - 20]],
      [[orphan, child, now - 20]],
    ]);
    expect(execFileSync.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(signal).toHaveBeenCalledWith(child, "SIGTERM");
    expect(signal).not.toHaveBeenCalledWith(orphan, expect.anything());
  });

  it("kills a child born between listing and signalling on the next listing", async () => {
    const now = process.uptime();
    const { signal } = await setup([
      [[child, command, now - 7]],
      [[grandchild, child, now - 6]],
      [],
    ]);
    expect(signal).toHaveBeenCalledWith(child, "SIGTERM");
    expect(signal).toHaveBeenCalledWith(grandchild, "SIGTERM");
  });

  it("neither kills nor reports an orphan from another session", async () => {
    const now = process.uptime();
    const { result, signal } = await setup([[[orphan, 999999, now - 6, 2]]]);
    expect(result).toBe("");
    expect(signal).not.toHaveBeenCalledWith(orphan, expect.anything());
  });

  it.each([true, false])("reports PowerShell failure and only uses taskkill for a running command (ended=%s)", async (ended) => {
    const { result, spawnSync } = await setup([new Error("MARKER_POWERSHELL_FAILURE")], ended);
    expect(result).toBe("; what it started may not all be killed: MARKER_POWERSHELL_FAILURE");
    if (ended) expect(spawnSync).not.toHaveBeenCalled();
    else expect(spawnSync).toHaveBeenCalledWith("taskkill", ["/PID", String(command), "/T", "/F"], expect.any(Object));
  });

  it("never signals pid zero or kj itself", async () => {
    const now = process.uptime();
    const { signal } = await setup([[[0, command, now - 7], [child, command, now - 7]], []]);
    expect(signal).not.toHaveBeenCalledWith(0, expect.anything());
    expect(signal).not.toHaveBeenCalledWith(process.pid, expect.anything());
  });
});
