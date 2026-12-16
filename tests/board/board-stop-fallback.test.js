import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Regression for the user's report: `kj board stop` returned
// "wasn't running" while a board was clearly serving requests on
// localhost:4000. Cause: the running server was built before the
// server-writes-own-PID fix (PR #508), so the PID file was either
// missing or pointing at a long-dead process. The CLI's PID-only
// stop path declared victory and walked away from the ghost.
//
// New stopBoard tries three strategies in order:
//   1. PID file (existing behaviour)
//   2. POST /api/board/shutdown (works against any modern server)
//   3. getPortOccupant + SIGTERM (for old servers without the API)

const httpRequest = vi.fn();
vi.mock("node:http", () => ({
  default: { request: (...args) => httpRequest(...args) },
}));

const portOccupant = vi.fn();
vi.mock("../../src/utils/port-occupant.js", () => ({
  getPortOccupant: (...args) => portOccupant(...args),
}));

let tmpHome;
const originalKill = process.kill;
let killCalls;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), "kj-board-stop-"));
  process.env.KJ_HOME = tmpHome;
  httpRequest.mockReset();
  portOccupant.mockReset();
  vi.resetModules();
  killCalls = [];
  // Stub process.kill globally so SIGTERM paths don't actually fire
  // in the test runner (signal 0 is still allowed for liveness probe).
  process.kill = (pid, sig) => {
    killCalls.push({ pid, sig });
    if (sig === 0) {
      // Probe-mode: throw ESRCH to signal "no such process" unless
      // the test sets ALIVE_PIDS.
      if (!global.__alivePids?.has(pid)) {
        const e = new Error("kill ESRCH");
        e.code = "ESRCH";
        throw e;
      }
      return true;
    }
    return true;
  };
});

afterEach(() => {
  process.kill = originalKill;
  delete global.__alivePids;
  rmSync(tmpHome, { recursive: true, force: true });
  delete process.env.KJ_HOME;
});

const BOARD_VERSION = JSON.stringify({ version: "1.0.0", boot_time: "2026-01-01T00:00:00.000Z" });
const SERVER = join(import.meta.dirname, "../../packages/hu-board/src/server.js");
const terms = () => killCalls.filter((c) => c.sig === "SIGTERM").map((c) => c.pid);

function fakeReq() {
  return { on: () => {}, end: () => {}, write: () => {}, destroy: () => {} };
}

function replyWith(cb, status, body) {
  const handlers = {};
  const res = { statusCode: status, resume: () => {}, on: (ev, fn) => { handlers[ev] = fn; } };
  setImmediate(() => { cb(res); handlers.data?.(body); handlers.end?.(); });
}

// GET /api/version answers `versionBody`; every other request answers `status`.
function mockHttpReply(status, versionBody = BOARD_VERSION) {
  httpRequest.mockImplementation((opts, cb) => {
    if (opts.path === "/api/version") replyWith(cb, 200, versionBody);
    else replyWith(cb, status, "{}");
    return fakeReq();
  });
}

// An old board: identifies itself on /api/version but has no shutdown endpoint.
function mockOldBoardNoShutdown() {
  httpRequest.mockImplementation((opts, cb) => {
    if (opts.path === "/api/version") {
      replyWith(cb, 200, BOARD_VERSION);
      return fakeReq();
    }
    const handlers = {};
    setImmediate(() => handlers.error?.(new Error("ECONNREFUSED")));
    return { ...fakeReq(), on: (ev, fn) => { handlers[ev] = fn; } };
  });
}

function mockHttpError() {
  httpRequest.mockImplementation(() => {
    const handlers = {};
    setImmediate(() => handlers.error?.(new Error("ECONNREFUSED")));
    return {
      on: (ev, cb) => { handlers[ev] = cb; },
      end: () => {},
      write: () => {},
      destroy: () => {},
    };
  });
}

// A board listening on `host` alone (IPv6-only on ::1): any other host refuses the connection.
function mockBoardOnlyOn(host) {
  httpRequest.mockImplementation((opts, cb) => {
    if (opts.host === host) {
      replyWith(cb, 200, opts.path === "/api/version" ? BOARD_VERSION : "{}");
      return fakeReq();
    }
    const handlers = {};
    setImmediate(() => handlers.error?.(new Error("ECONNREFUSED")));
    return { ...fakeReq(), on: (ev, fn) => { handlers[ev] = fn; } };
  });
}

describe("stopBoard — three-step fallback", () => {
  it("strategy 1: live PID in the file → SIGTERM via PID, reports via:pidfile", async () => {
    writeFileSync(join(tmpHome, "hu-board.pid"), "12345");
    global.__alivePids = new Set([12345]);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000 });
    expect(result).toMatchObject({ wasRunning: true, pid: 12345, via: "pidfile" });
    expect(killCalls.some((c) => c.pid === 12345 && c.sig === "SIGTERM")).toBe(true);
  });

  it("strategy 2: stale PID file → API shutdown succeeds, reports via:api", async () => {
    writeFileSync(join(tmpHome, "hu-board.pid"), "99999");
    // 99999 is NOT in __alivePids → isProcessAlive returns false → fall through
    mockHttpReply(200);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000 });
    expect(result).toMatchObject({ wasRunning: true, via: "api" });
  });

  it("strategy 2: PID file missing entirely → API shutdown still works", async () => {
    mockHttpReply(200);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000 });
    expect(result.via).toBe("api");
  });

  it("strategy 3: API endpoint unavailable (old build) → port-occupant SIGTERM, reports via:port-occupant", async () => {
    mockOldBoardNoShutdown();
    portOccupant.mockResolvedValue({ port: 4000, pid: 7777, command: "node", raw: "" });
    const readCommandLine = vi.fn().mockResolvedValue(`/usr/bin/node ${SERVER}`);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000, readCommandLine });
    expect(result).toMatchObject({ wasRunning: true, pid: 7777, via: "port-occupant" });
    expect(readCommandLine).toHaveBeenCalledWith(7777);
    expect(killCalls.some((c) => c.pid === 7777 && c.sig === "SIGTERM")).toBe(true);
  });

  const notProven = (host) => `something listens on ${host}:4000 but kj cannot confirm it is the HU Board: not stopped`;
  const notSeen = (host) => `kj cannot look up what listens on ${host}:4000: not stopped`;
  it.each([
    ["a foreign process on 127.0.0.1 while the board answers on ::1", "::1", async () => ({ pid: 7777 }), "/usr/bin/node /srv/other/server.js", notProven],
    ["an editor on the board file", "127.0.0.1", async () => ({ pid: 7777 }), `vim ${SERVER}`, notProven],
    ["an occupant with no visible pid", "127.0.0.1", async () => ({ pid: null }), `/usr/bin/node ${SERVER}`, notProven],
    ["no occupant found", "127.0.0.1", async () => null, `/usr/bin/node ${SERVER}`, notSeen],
    ["a failed lookup", "127.0.0.1", async () => { throw new Error("lsof missing"); }, `/usr/bin/node ${SERVER}`, notSeen],
  ])("strategy 3, %s: nothing is killed and it is unconfirmed, never 'not running' (HU-5770)", async (_name, bind, lookup, line, message) => {
    mockOldBoardNoShutdown();
    portOccupant.mockImplementation(lookup);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000, bind, readCommandLine: vi.fn().mockResolvedValue(line) });
    expect(result).toEqual({ ok: false, unconfirmed: true, error: message(bind) });
    expect(terms()).toEqual([]);
  });

  it("nothing running anywhere → wasRunning:false, no kill calls", async () => {
    mockHttpError();
    portOccupant.mockResolvedValue(null);
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000 });
    expect(result).toEqual({ ok: true, wasRunning: false });
    expect(killCalls.filter((c) => c.sig === "SIGTERM")).toHaveLength(0);
  });

  it("API succeeds preempts the port-occupant fallback (no double-kill)", async () => {
    mockHttpReply(200);
    portOccupant.mockResolvedValue({ port: 4000, pid: 8888, command: "node", raw: "" });
    const { stopBoard } = await import("../../src/commands/board.js");
    await stopBoard({ port: 4000 });
    expect(killCalls.filter((c) => c.sig === "SIGTERM")).toHaveLength(0);
    expect(portOccupant).not.toHaveBeenCalled();
  });

  it("HU-4111: a foreign HTTP server on the port is neither shut down nor killed", async () => {
    mockHttpReply(200, "<html>not a board</html>");
    portOccupant.mockResolvedValue({ port: 4000, pid: 5555, command: "node", raw: "" });
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4000 });
    expect(result).toEqual({ ok: true, wasRunning: false });
    expect(killCalls.filter((c) => c.sig === "SIGTERM")).toHaveLength(0);
    expect(portOccupant).not.toHaveBeenCalled();
    expect(httpRequest.mock.calls.some(([o]) => o.method === "POST")).toBe(false);
  });
});

describe("stopBoard — bound to one non-loopback address (KJC-BUG-0693)", () => {
  async function stopAt(bind, listener, commandLine = "") {
    mockHttpError();
    const { stopBoard } = await import("../../src/commands/board.js");
    const findListener = vi.fn().mockResolvedValue(listener);
    const readCommandLine = vi.fn().mockResolvedValue(commandLine);
    const result = await stopBoard({ port: 4321, bind, findListener, readCommandLine });
    return { result, findListener };
  }

  it("stops the board daemon listening on that address", async () => {
    const { result, findListener } = await stopAt("100.64.0.7", { pid: 4242 }, `/usr/bin/node ${SERVER}`);
    expect(findListener).toHaveBeenCalledWith("100.64.0.7", 4321);
    expect(result).toEqual({ ok: true, wasRunning: true, pid: 4242, via: "address-occupant" });
    expect(terms()).toEqual([4242]);
  });

  // startBoard spawns the daemon with process.execPath, and that binary is not always called node.
  it.each([
    ["nodejs, as Debian names node", "/usr/bin/nodejs", undefined],
    ["kj's own node binary, whatever its file name", "/opt/runtimes/bin/node22-lts", "/opt/runtimes/bin/node22-lts"],
  ])("stops the board daemon run by %s", async (_name, executable, execPath) => {
    const realExecPath = process.execPath;
    process.execPath = execPath ?? realExecPath;
    try {
      const { result } = await stopAt("100.64.0.7", { pid: 4242 }, `${executable} ${SERVER}`);
      expect(result).toEqual({ ok: true, wasRunning: true, pid: 4242, via: "address-occupant" });
      expect(terms()).toEqual([4242]);
    } finally {
      process.execPath = realExecPath;
    }
  });

  it.each([
    ["a foreign server", { pid: 4242 }, "/usr/bin/node /srv/other/server.js"],
    ["an editor on the board file", { pid: 4242 }, `vim ${SERVER}`],
    ["another binary, not node nor kj's own, on the board file", { pid: 4242 }, `/opt/runtimes/bin/node22-lts ${SERVER}`],
    ["a listener with no visible pid", { pid: null }, ""],
    ["a failed lookup", { unknown: true }, ""],
  ])("never stops %s and does not say it was not running", async (_name, listener, commandLine) => {
    const { result } = await stopAt("100.64.0.7", listener, commandLine);
    expect(result).toMatchObject({ ok: false, unconfirmed: true });
    expect(result).not.toHaveProperty("wasRunning");
    expect(terms()).toEqual([]);
  });

  it("nothing listening there → wasRunning:false", async () => {
    const { result } = await stopAt("100.64.0.7", null);
    expect(result).toEqual({ ok: true, wasRunning: false });
  });

  it.each([
    ["127.0.0.1", "127.0.0.1"], ["localhost", "localhost"], ["::1", "::1"], ["0.0.0.0", "127.0.0.1"], ["::", "127.0.0.1"],
  ])("bind %s keeps the loopback path, asked at %s", async (bind, host) => {
    const { result, findListener } = await stopAt(bind, { pid: 4242 });
    expect(result).toEqual({ ok: true, wasRunning: false });
    expect(findListener).not.toHaveBeenCalled();
    expect(httpRequest.mock.calls.map(([o]) => o.host)).toEqual([host]);
  });

  it("a board listening only on ::1, with no pid file, is shut down there", async () => {
    mockBoardOnlyOn("::1");
    const { stopBoard } = await import("../../src/commands/board.js");
    const result = await stopBoard({ port: 4321, bind: "::1" });
    expect(result).toEqual({ ok: true, wasRunning: true, pid: null, via: "api" });
    expect(httpRequest.mock.calls.filter(([o]) => o.method === "POST").map(([o]) => o.host)).toEqual(["::1"]);
  });

  it("boardCommand passes bind on, and reports the unconfirmed stop with a non-zero exit", async () => {
    mockHttpError();
    const findListener = vi.fn().mockResolvedValue({ unknown: true });
    vi.doMock("../../src/utils/port-occupant.js", () => ({ getAddressListener: findListener, getPortOccupant: portOccupant }));
    const { boardCommand } = await import("../../src/commands/board.js");
    const logger = { info: vi.fn(), error: vi.fn() };
    const before = process.exitCode;
    await boardCommand({ action: "stop", port: 4321, bind: "100.64.0.7", logger });
    expect(process.exitCode).toBe(1);
    process.exitCode = before;
    expect(findListener).toHaveBeenCalledWith("100.64.0.7", 4321);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("not stopped"));
    expect(logger.info).not.toHaveBeenCalled();
    vi.doUnmock("../../src/utils/port-occupant.js");
  });
});
