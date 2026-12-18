import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

// The real spawn is replaced so no `kj` boots; the child is an EventEmitter like ChildProcess.
const children = [];
vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => {
    const child = new EventEmitter();
    child.pid = 4242;
    child.unref = () => {};
    children.push(child);
    return child;
  }),
}));

const openFds = () => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;

let tmpHome;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), "hu-board-spawn-"));
  vi.stubEnv("KARAJAN_HOME", tmpHome); // the canonical home wins over KJ_HOME: no run log reaches a real one
  children.length = 0;
});

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("spawnKj", () => {
  it("does not keep the run-log descriptors open in the board process", async () => {
    const { runKjCommand } = await import("../src/command-runner.js");
    runKjCommand({ command: "clean" }); // warm-up: lazy imports open their own descriptors
    const before = openFds();
    for (let i = 0; i < 10; i++) expect(runKjCommand({ command: "clean" }).ok).toBe(true);
    expect(openFds()).toBe(before);
  });

  it("survives a spawn failure reported on the child's error event", async () => {
    const { runKjCommand } = await import("../src/command-runner.js");
    expect(runKjCommand({ command: "clean" }).ok).toBe(true);
    // An EventEmitter with no 'error' listener throws here, which takes the board down.
    expect(() => children[0].emit("error", new Error("spawn EAGAIN"))).not.toThrow();
  });

  it("writes a spawn failure from the child's error event into the run log", async () => {
    const { runKjCommand } = await import("../src/command-runner.js");
    const { logPath } = runKjCommand({ command: "clean" });
    expect(() => children[0].emit("error", new Error("spawn EAGAIN"))).not.toThrow();
    expect(readFileSync(logPath, "utf8")).toContain("kj board: spawn failed: spawn EAGAIN");
  });

  it("closes the run-log descriptors when spawn throws synchronously", async () => {
    const { runKjCommand } = await import("../src/command-runner.js");
    runKjCommand({ command: "clean" }); // warm-up, as in the first test
    const before = openFds();
    vi.mocked(spawn).mockImplementationOnce(() => { throw new Error("spawn EINVAL"); });
    expect(() => runKjCommand({ command: "clean" })).toThrow("spawn EINVAL");
    expect(openFds()).toBe(before);
  });

  it("keeps the board up when the run log cannot take the spawn failure either", async () => {
    const { runKjCommand } = await import("../src/command-runner.js");
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    runKjCommand({ command: "clean" });
    rmSync(tmpHome, { recursive: true, force: true }); // the run log's directory is gone
    expect(() => children[0].emit("error", new Error("spawn EAGAIN"))).not.toThrow();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("spawn EAGAIN"));
    stderr.mockRestore();
  });
});
