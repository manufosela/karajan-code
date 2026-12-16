import { describe, expect, it, vi, beforeEach } from "vitest";
import net from "node:net";
import os from "node:os";

vi.mock("../../src/utils/process.js", () => ({
  runCommand: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

describe("utils/port-occupant", () => {
  let getPortOccupant, runCommand;

  beforeEach(async () => {
    vi.resetAllMocks();
    ({ getPortOccupant } = await import("../../src/utils/port-occupant.js"));
    ({ runCommand } = await import("../../src/utils/process.js"));
  });

  it("parses lsof -Fpcn output into pid + command", async () => {
    if (process.platform === "win32") return; // skip on Windows
    runCommand.mockResolvedValue({
      exitCode: 0,
      stdout: "p12345\ncnode\nn*:4000",
      stderr: "",
    });
    const occ = await getPortOccupant(4000);
    expect(occ).not.toBeNull();
    expect(occ.pid).toBe(12345);
    expect(occ.command).toBe("node");
    expect(occ.port).toBe(4000);
  });

  it("returns null when lsof and ss both produce no output", async () => {
    if (process.platform === "win32") return;
    runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "" });
    const occ = await getPortOccupant(4000);
    expect(occ).toBeNull();
  });

  it("falls back to ss parsing when lsof returns nothing", async () => {
    if (process.platform === "win32") return;
    runCommand.mockImplementation((cmd) => {
      if (cmd === "lsof") return Promise.resolve({ exitCode: 1, stdout: "", stderr: "" });
      return Promise.resolve({
        exitCode: 0,
        stdout: 'LISTEN 0 511 0.0.0.0:4000 0.0.0.0:* users:(("node",pid=54321,fd=20))',
        stderr: "",
      });
    });
    const occ = await getPortOccupant(4000);
    expect(occ).not.toBeNull();
    expect(occ.pid).toBe(54321);
    expect(occ.command).toBe("node");
  });

  it("never throws on unexpected errors (best-effort)", async () => {
    if (process.platform === "win32") return;
    runCommand.mockRejectedValue(new Error("boom"));
    const occ = await getPortOccupant(4000);
    expect(occ).toBeNull();
  });
});

describe("utils/port-occupant getAddressListener (KJC-BUG-0693)", () => {
  let getAddressListener, runCommand, lookup;
  const NETLINK_DENIED = { exitCode: 0, stdout: "", stderr: "Cannot open netlink socket: Operation not permitted\n" };
  const answer = (ss, lsof) => runCommand.mockImplementation(async (cmd) => (cmd === "ss" ? ss : lsof));
  /** What `ss -tlnpH` prints for listeners on :4000, one [local address, pid] each. */
  const ssLists = (...sockets) => ({ exitCode: 0, stderr: "", stdout: sockets
    .map(([local, pid]) => `LISTEN 0      511    ${local}:4000 0.0.0.0:* users:(("node",pid=${pid},fd=20))`).join("\n") });

  beforeEach(async () => {
    vi.resetAllMocks();
    ({ getAddressListener } = await import("../../src/utils/port-occupant.js"));
    ({ runCommand } = await import("../../src/utils/process.js"));
    ({ lookup } = await import("node:dns/promises"));
  });

  it("asks ss for every listener on the port, so a wildcard one is seen too", async () => {
    answer(ssLists(["[::1]", 4242]));
    expect(await getAddressListener("::1", 4000)).toEqual({ pid: 4242 });
    expect(runCommand).toHaveBeenCalledWith("ss", ["-tlnpH", "sport = :4000"]);
  });

  it.each([
    ["0.0.0.0 takes a specific IPv4 address", "0.0.0.0", "100.64.0.7", { pid: 4242 }],
    ["* (IPv6 dual-stack) takes an IPv4 address", "*", "100.64.0.7", { pid: 4242 }],
    ["* (IPv6 dual-stack) takes an IPv6 address", "*", "fd7a:115c:a1e0::1", { pid: 4242 }],
    ["[::] (IPv6 only) takes an IPv6 address", "[::]", "fd7a:115c:a1e0::1", { pid: 4242 }],
    ["[::] (IPv6 only) never takes an IPv4 address", "[::]", "100.64.0.7", null],
    ["0.0.0.0 never takes an IPv6 address", "0.0.0.0", "fd7a:115c:a1e0::1", null],
    ["a socket on another address is not on this one", "10.0.0.5", "100.64.0.7", null],
    ["an IPv6 address matches however it is written", "[fd7a:115c:a1e0::1]", "FD7A:115C:A1E0:0:0:0:0:1", { pid: 4242 }],
    ["the zone or bound device is not part of the address", "[fe80::1]%eth0", "fe80::1%eth0", { pid: 4242 }],
  ])("%s", async (_name, local, address, expected) => {
    answer(ssLists([local, 4242]));
    expect(await getAddressListener(address, 4000)).toEqual(expected);
  });

  it("a socket bound to the address beats a wildcard (BSD lets both listen at once)", async () => {
    answer(ssLists(["*", 1111], ["100.64.0.7", 2222], ["0.0.0.0", 3333]));
    expect(await getAddressListener("100.64.0.7", 4000)).toEqual({ pid: 2222 });
  });

  it("ss with no output and no error → nothing listens there", async () => {
    answer({ exitCode: 0, stdout: "", stderr: "" });
    expect(await getAddressListener("100.64.0.7", 4000)).toBeNull();
    expect(runCommand).toHaveBeenCalledTimes(1);
  });

  it("ss exiting 0 with an error on stderr is a failed lookup: lsof answers instead, the bound socket beating its *", async () => {
    answer(NETLINK_DENIED, { exitCode: 0, stdout: "p1111\nn*:4000\np4242\nn100.64.0.7:4000\n", stderr: "" });
    expect(await getAddressListener("100.64.0.7", 4000)).toEqual({ pid: 4242 });
    expect(runCommand).toHaveBeenLastCalledWith("lsof", ["-w", "-nP", "-iTCP:4000", "-sTCP:LISTEN", "-Fpn"]);
  });

  it.each(["100.64.0.7", "fd7a:115c:a1e0::1"])("lsof's * never says if it takes IPv4, IPv6 or both: %s → unknown, never its pid", async (address) => {
    answer(NETLINK_DENIED, { exitCode: 0, stdout: "p4242\nn*:4000\n", stderr: "" });
    expect(await getAddressListener(address, 4000)).toEqual({ unknown: true });
  });

  it.each([
    ["only sockets on other addresses", { exitCode: 0, stdout: "p4242\nn127.0.0.1:4000\nn[::1]:4000\n", stderr: "" }],
    ["exit 1 and nothing on stderr", { exitCode: 1, stdout: "", stderr: "" }],
  ])("lsof with %s → nothing listens there", async (_name, lsof) => {
    answer(NETLINK_DENIED, lsof);
    expect(await getAddressListener("100.64.0.7", 4000)).toBeNull();
  });

  it.each([
    ["its reason on stderr", "spawn lsof ENOENT"],
    ["a quiet stderr", ""],
  ])("ss exiting 0 with an error on stderr and no lsof (%s) → unknown, never 'nothing listens'", async (_name, stderr) => {
    answer(NETLINK_DENIED, { exitCode: 1, stdout: "", stderr, spawnError: "ENOENT" });
    expect(await getAddressListener("100.64.0.7", 4000)).toEqual({ unknown: true });
  });

  it("a host name is looked up as listen() looks it up", async () => {
    lookup.mockResolvedValue({ address: "100.64.0.7", family: 4 });
    answer(ssLists(["100.64.0.7", 4242]));
    expect(await getAddressListener("board.tailnet.example", 4000)).toEqual({ pid: 4242 });
    expect(lookup).toHaveBeenCalledWith("board.tailnet.example");
  });

  it("a host name that does not resolve → unknown, never 'nothing listens'", async () => {
    lookup.mockRejectedValue(new Error("getaddrinfo ENOTFOUND board.tailnet.example"));
    expect(await getAddressListener("board.tailnet.example", 4000)).toEqual({ unknown: true });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("a real listener on 0.0.0.0 is found through a specific local address", async ({ skip }) => {
    const address = Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
    skip(!address, "this host has no non-loopback IPv4 address");
    const { runCommand: realRunCommand } = await vi.importActual("../../src/utils/process.js");
    runCommand.mockImplementation(realRunCommand);
    const server = await new Promise((resolve) => { const s = net.createServer().listen(0, "0.0.0.0", () => resolve(s)); });
    try {
      const listener = await getAddressListener(address, server.address().port);
      skip(listener?.unknown === true, "neither ss nor lsof can list sockets here");
      expect(listener).toEqual({ pid: process.pid });
    } finally {
      server.close();
    }
  });
});
