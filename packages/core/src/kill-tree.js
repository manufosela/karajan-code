// HU-6350: kills all that a command started. process.js calls it when a command reaches a limit.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const [isWin, isLinux] = ["win32", "linux"].map((name) => process.platform === name);
export const KILL_SIGNAL = isWin ? "SIGTERM" : "SIGKILL";
const KILL_MS = 5000; // how long kj tries to kill what a command started
const MARK = "KJ_CALL_";
// How ps shows on macOS what launchd started: another user's, a program of the system, which hides its environment, or a service.
const LAUNCHD = /(?:^\s*(?:\S+\s+){4}(?:\(|\/System\/|\/usr\/(?:libexec|sbin)\/))|(?: XPC_SERVICE_NAME=[^0])/;

/** What tells the processes of a command: `mark`, an environment variable that all it starts inherits (a nested kj adds its own and keeps this one), and `startedAt`, in seconds since kj started; process.js adds `endedAt` when the command ends. */
export const newCall = () => ({ mark: `${MARK}${randomUUID().replaceAll("-", "")}`, startedAt: process.uptime() });

/** What /proc says of a process; null when it has ended, or kj may not read it. */
function readProc(pid, file) {
  try {
    return readFileSync(`/proc/${pid}/${file}`, "utf8");
  } catch {
    return null;
  }
}

/** Every process but the `others`, from /proc: a Linux image may lack ps. */
function procProcesses(others) {
  return readdirSync("/proc").map(Number).filter((pid) => pid > 0 && !others.has(pid)).map((pid) => {
    const fields = readProc(pid, "stat")?.split(") ").at(-1).split(" ") ?? ["X"]; // the name before them may hold anything
    return { pid, ppid: Number(fields[1]), state: fields[0], start: Number(fields[19]) / 100, environment: readProc(pid, "environ") };
  });
}

/** Every process, from ps, which on macOS lists the environment too. */
function psProcesses() {
  const environment = process.platform === "darwin" ? ["-E", "-ww", "-o", "args="] : [];
  const rows = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "etime=", ...environment], { encoding: "utf8", stdio: "pipe", timeout: 5000, maxBuffer: Infinity });
  return rows.trim().split("\n").map((row) => {
    const [pid, ppid, state, age] = row.trim().split(/\s+/, 4);
    const seconds = age.split(/\D/).reverse().reduce((sum, part, i) => sum + Number(part) * [1, 60, 3600, 86400][i], 0); // [[dd-]hh:]mm:ss
    return { pid: Number(pid), ppid: Number(ppid), state, start: -seconds, environment: row };
  });
}

/** Every process but the `others`, from PowerShell. Windows hides their environment, and an orphan keeps the pid of its parent, which a later process may have by now: here its `ppid` is null, and one that is surely the command's shows the `mark`. */
function winProcesses(others, { mark, pid, startedAt, endedAt }, tree) {
  const [{ SystemRoot }, kjStart] = [process.env, Date.now() - process.uptime() * 1000];
  const query = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,SessionId,CreationDate | ConvertTo-Json -Compress";
  const table = execFileSync(`${SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, ["-NoProfile", "-NonInteractive", "-Command", query], { encoding: "utf8", stdio: "pipe", timeout: 20000, maxBuffer: Infinity, windowsHide: true, env: { SystemRoot } });
  const rows = new Map(JSON.parse(table).map((row) => [row.ProcessId, { ...row, start: (Number(/-?\d+/.exec(row.CreationDate)) - kjStart) / 1000 }])); // "/Date(ms)/"
  return [...rows.values()].filter((row) => !others.has(row.ProcessId)).map(({ ProcessId, ParentProcessId: ppid, SessionId, start }) => {
    if (rows.get(ppid)?.start <= start) return { pid: ProcessId, ppid, start }; // its parent is alive
    const mine = start > startedAt - 1 && (tree.has(ppid) || (ppid === pid && start < endedAt + 1)); // a second: the clocks may differ
    return { pid: ProcessId, ppid: null, start, environment: mine ? mark : null, otherSession: SessionId !== rows.get(process.pid).SessionId };
  });
}

const listing = { linux: procProcesses, win32: winProcesses }[process.platform] ?? psProcesses;
/** Every process alive but the `others`. `start`: when each one started, in seconds since a moment that is the same for them all. Never pid 0: no command starts it, and a signal to it reaches every process of kj's own group. */
const processes = (others, call, tree) => listing(others, call, tree).filter(({ pid, state }) => pid > 0 && !/^[ZX]/.test(state));

/**
 * One listing. Adds to `tree` each process with the `mark` of the command, which it keeps when its parent ends, and each one
 * under them. The rest go to `others`: they will never be the command's, so they are read once. Returns the alive ones of `tree`.
 */
function growTree(tree, others, call) {
  const alive = processes(others, call, tree).filter(({ pid }) => pid !== process.pid); // never kj itself: on Windows the command may have the pid of its dead parent
  for (const { pid, environment } of alive) if (environment?.includes(call.mark)) tree.add(pid);
  for (const parent of tree) { // walks what it adds too: one listing covers every generation
    for (const { pid, ppid } of alive) if (ppid === parent) tree.add(pid);
  }
  for (const { pid, environment } of alive) if (!tree.has(pid) && environment !== "") others.add(pid); // empty while it starts a program
  return alive.filter(({ pid }) => tree.has(pid));
}

function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch { /* it has ended, or kj may not signal it: the next listing tells */ }
  }
}

/** Whether an orphan is surely not the command's: it has the mark of another one, or is of another service or terminal, as its Windows session, its cgroup or launchd's traits show. */
const isAnothers = ({ pid, environment, otherSession }, mark) => otherSession || (environment?.includes(MARK) && !environment.includes(mark))
  || (isLinux ? readProc(pid, "cgroup") !== readProc("self", "cgroup") : LAUNCHD.test(environment));

/**
 * The orphans that may be the command's and growTree cannot tell, as their environment was replaced or Windows hides it: those that
 * started after it. kj cannot be sure, so it does not kill them. Whoever adopts orphans here, init or one nearer to kj, adopts `probe`.
 */
function strays(call) {
  const probe = isWin ? null : Number(execFileSync("sh", ["-c", "sleep 9 >/dev/null 2>&1 & echo $!"], { encoding: "utf8", stdio: "pipe", env: { ...process.env, [call.mark]: "1" } }));
  const alive = new Map(processes(new Set(), call, new Set()).map((one) => [one.pid, one]));
  if (probe) signalAll([probe], KILL_SIGNAL);
  const own = new Set([process.pid, probe]);
  for (const pid of own) own.add(alive.get(pid)?.ppid); // and all above them: kj may be an orphan too
  const [adopter, kjStart] = isWin ? [null, 0] : [alive.get(probe).ppid, alive.get(process.pid).start];
  const since = kjStart + call.startedAt - (isLinux ? 0.01 : 1); // as a listing rounds it
  return [...alive.values()].filter((one) => one.ppid === adopter && one.start >= since && !own.has(one.pid) && !isAnothers(one, call.mark)).map(({ pid }) => pid);
}

/**
 * Kills all that the command of `call` started, also when the command itself has ended. It stops them until a listing shows
 * them all stopped, so nobody is left to start a child that the kill would miss, and ends on one that shows none alive. It is
 * synchronous to leave them no time between a listing and its signals: tens of milliseconds, about KILL_MS at most. Windows stops
 * no process, so there each listing, of about a second, kills all it finds. Returns the stderr suffix of what may still run.
 */
export function killTree({ pid, exitCode, signalCode }, call) {
  const ended = exitCode !== null || signalCode !== null; // its pid may be another process's by now
  const [tree, others] = [new Set(ended ? [] : [pid]), new Set()];
  const list = () => growTree(tree, others, { ...call, pid });
  try {
    for (let alive = list(), start = Date.now(); alive.length > 0; alive = list()) {
      // The last found first: the kernel may resume a stopped process whose parent dies before it.
      const pids = alive.map((one) => one.pid).reverse();
      const elapsed = Date.now() - start;
      if (elapsed > KILL_MS) throw new Error(`still running: ${pids.join(", ")}`);
      const stopped = isWin || alive.every(({ state }) => /^T/i.test(state));
      signalAll(pids, stopped || elapsed > KILL_MS / 2 ? KILL_SIGNAL : "SIGSTOP"); // one that kj may not stop never stops
    }
    const unsure = strays(call);
    return unsure.length > 0 ? `; it may have started these processes, which kj did not kill: ${unsure.join(", ")}` : "";
  } catch (error) {
    if (isWin && !ended) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 20000, windowsHide: true }); // finds them by itself when kj cannot
    signalAll(tree, KILL_SIGNAL);
    return `; what it started may not all be killed: ${error.message}`;
  }
}
