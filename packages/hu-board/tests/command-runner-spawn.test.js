import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";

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
  process.env.KJ_HOME = tmpHome;
  children.length = 0;
});

afterEach(() => {
  rmSync(tmpHome, { recursive: true, force: true });
  delete process.env.KJ_HOME;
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
});
