/**
 * Detect which process is holding a TCP port. Cross-platform best-effort:
 *   - Linux/macOS: try `lsof -iTCP:PORT -sTCP:LISTEN -n -P -Fpcn` (parsable),
 *     fall back to `ss -tlnp` for Linux-only pid detection.
 *   - Windows: `netstat -ano` + `tasklist` to resolve image name.
 *
 * Returns null if the port is free or we cannot determine the occupant.
 * Never throws — designed to enrich diagnostic messages, not to gate logic.
 */

import { lookup } from "node:dns/promises";
import { isIP, SocketAddress } from "node:net";
import { runCommand } from "./process.js";
import { escapeRegExp } from "./escape-regexp.js";

/**
 * @typedef {Object} PortOccupant
 * @property {number} port
 * @property {number|null} pid
 * @property {string|null} command      - process name ("karajan-sonarqube", "node", etc.)
 * @property {string} raw               - raw tool output for debugging
 */

/**
 * @param {number} port
 * @returns {Promise<PortOccupant|null>}
 */
export async function getPortOccupant(port) {
  if (process.platform === "win32") {
    return detectWindows(port);
  }
  const byLsof = await detectLsof(port);
  if (byLsof) return byLsof;
  return detectSs(port);
}

/**
 * KJC-BUG-0693: who takes connections to `address:port`: a socket bound to that address, or a
 * wildcard one. ss first (it shows the socket even when the pid belongs to another user), lsof
 * where ss is missing or fails. Both list every listener on the port; the address is matched here.
 * @returns {Promise<{pid: number|null}|{unknown: true}|null>} null when nothing listens there,
 *   `unknown` when no tool could answer, or only an lsof `*` could be the taker.
 */
export async function getAddressListener(address, port) {
  const target = await resolveAddress(address);
  if (!target) return { unknown: true };
  const sockets = readSsSockets(await runCommand("ss", ["-tlnpH", `sport = :${port}`]), port)
    ?? readLsofSockets(await runCommand("lsof", ["-w", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"]));
  return sockets ? listenerFor(sockets, target) : { unknown: true };
}

/** `address` as ss and lsof print it: a host name looked up as listen() looks it up. Null if it cannot be. */
async function resolveAddress(address) {
  try {
    return canonical(isIP(address) ? address : (await lookup(address)).address);
  } catch {
    return null;
  }
}

/** An address without brackets, zone or bound device ("[fe80::1]%eth0"), IPv6 compressed and lower-case. */
function canonical(host) {
  const bare = host.replace(/%.*$/, "").replace(/^\[(.*)\]$/, "$1");
  return isIP(bare) === 6 ? new SocketAddress({ address: bare, family: "ipv6" }).address : bare;
}

/** The host of a listening socket as ss and lsof print it, "<host>:<port>". */
const hostOf = (socket = "") => canonical(socket.slice(0, socket.lastIndexOf(":")));

/** The families each wildcard takes, as ss prints them: `*` is an IPv6 dual-stack one. */
const WILDCARD_FAMILIES = new Map([["*", [4, 6]], ["0.0.0.0", [4]], ["::", [6]]]);

/**
 * The listener a connection to `target` reaches: one bound to it beats a wildcard (BSD lets both
 * listen). With none bound, an ambiguous lsof `*` might be the taker or not: unknown.
 */
function listenerFor(sockets, target) {
  const bound = sockets.find(({ host }) => host === target);
  if (bound) return { pid: bound.pid };
  if (sockets.some(({ ambiguous }) => ambiguous)) return { unknown: true };
  const wildcard = sockets.find(({ host }) => WILDCARD_FAMILIES.get(host)?.includes(isIP(target)));
  return wildcard ? { pid: wildcard.pid } : null;
}

/** ss's listeners. It can exit 0 with an error and no output ("Cannot open netlink socket"): no answer. */
function readSsSockets({ exitCode, stdout = "", stderr = "" }, port) {
  if (exitCode !== 0 || (!stdout.trim() && stderr.trim())) return null;
  return stdout.split("\n").filter((line) => line.trim()).map((line) => ({
    host: hostOf(line.split(/\s+/).find((column) => column.endsWith(`:${port}`))),
    pid: Number(line.match(/pid=(\d+)/)?.[1]) || null,
  }));
}

/** An lsof listener. lsof prints every wildcard as `*`, never saying if it takes IPv4, IPv6 or both. */
const lsofSocket = (host, pid) => ({ host, pid, ambiguous: host === "*" });

/** lsof's listeners: `p<pid>`, then `n<host>:<port>` for each socket. Exit 1, stderr quiet: none. */
function readLsofSockets({ exitCode, stdout = "", stderr = "", spawnError }) {
  if (exitCode === 1 && !stderr.trim() && !spawnError) return [];
  if (exitCode !== 0) return null;
  const sockets = [];
  let pid = null;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1)) || null;
    else if (line.startsWith("n")) sockets.push(lsofSocket(hostOf(line.slice(1)), pid));
  }
  return sockets;
}

async function detectLsof(port) {
  try {
    const res = await runCommand("lsof", [
      `-iTCP:${port}`,
      "-sTCP:LISTEN",
      "-n",
      "-P",
      "-Fpcn",
    ]);
    if (res.exitCode !== 0 || !res.stdout.trim()) return null;
    // Format: lines starting with p<pid>, c<command>, n<name>
    const lines = res.stdout.split("\n").filter(Boolean);
    let pid = null;
    let command = null;
    for (const line of lines) {
      if (line.startsWith("p")) pid = Number(line.slice(1)) || null;
      else if (line.startsWith("c")) command = line.slice(1) || null;
    }
    return { port, pid, command, raw: res.stdout };
  } catch {
    return null;
  }
}

async function detectSs(port) {
  try {
    const res = await runCommand("ss", ["-tlnpH", `sport = :${port}`]);
    if (res.exitCode !== 0 || !res.stdout.trim()) return null;
    // Example line: LISTEN 0 511 0.0.0.0:4000 0.0.0.0:* users:(("node",pid=12345,fd=20))
    const match = res.stdout.match(/users:\(\("([^"]+)",pid=(\d+)/);
    if (!match) return null;
    return { port, pid: Number(match[2]), command: match[1], raw: res.stdout };
  } catch {
    return null;
  }
}

async function detectWindows(port) {
  try {
    const netstat = await runCommand("netstat", ["-ano"]);
    if (netstat.exitCode !== 0) return null;
    const line = netstat.stdout
      .split(/\r?\n/)
      .find((l) => l.match(new RegExp(`:${escapeRegExp(port)}\\s+.*LISTENING`)));
    if (!line) return null;
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts[parts.length - 1]) || null;
    if (!pid) return { port, pid: null, command: null, raw: line };
    const tasklist = await runCommand("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
    const command = parseTasklist(tasklist.stdout);
    return { port, pid, command, raw: `${line}\n${tasklist.stdout}` };
  } catch {
    return null;
  }
}

function parseTasklist(stdout) {
  const line = stdout.split(/\r?\n/).find(Boolean);
  if (!line) return null;
  const match = line.match(/^"([^"]+)"/);
  return match ? match[1] : null;
}
