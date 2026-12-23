/**
 * The layers that make a command a HUMAN act (ADR 0009), out of the supervisor's
 * seal so that other human-only commands use the very same ones (KJC-TSK-0951).
 *
 *  1-2. the environment and the terminal: an agent session declares itself;
 *  3.   the process ancestry: a kj launched by an agent DESCENDS from it, and
 *       that is in /proc (ps on macOS, the process table on Windows) whoever
 *       fakes the pty or cleans the environment;
 *  4.   a random nonce typed back, read from the real controlling terminal.
 */
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, writeSync } from "node:fs";
import { describeTyped, logAct, typedReason } from "./acts-log.js";

const AGENT_PROC = /claude|codex|copilot|gemini|opencode|\bagy\b/i;

const procRead = (p) => {
  const stat = readFileSync(`/proc/${p}/stat`, "utf8");
  const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  let cmd = "";
  try { cmd = readFileSync(`/proc/${p}/cmdline`).toString("utf8").replaceAll("\0", " "); } catch { /* gone */ }
  return { ppid, cmd };
};

// KJC-TSK-1084: without /proc (macOS) the chain comes from ps, so a human
// there is not refused for an ancestry nobody could read.
// The system binary by absolute path: a ps resolved through PATH could be the
// agent's own forgery prepended to it.
const PS_BIN = ["/bin/ps", "/usr/bin/ps"].find((p) => existsSync(p)) ?? null;
const psOutput = (p) => {
  if (!PS_BIN) throw new Error("no system ps (/bin/ps, /usr/bin/ps)");
  return execFileSync(PS_BIN, ["-o", "ppid=", "-o", "command=", "-p", String(p)], { encoding: "utf8", env: {} });
};
const psRead = (ps) => (p) => {
  const m = /^\s*(\d+)\s+(.*)$/s.exec(String(ps(p) ?? ""));
  if (!m) throw new Error(`ps gave nothing for pid ${p}`);
  return { ppid: Number(m[1]), cmd: m[2].trim() };
};

// KJC-BUG-0647: Windows has neither /proc nor ps; the table comes from the SYSTEM
// PowerShell by absolute path, under the directory the kernel's \SystemRoot link resolves
// to: not the SystemRoot variable (the agent controls the environment), nor a guessed
// C:\Windows (Windows may live on another volume).
const WIN_ROOT_LINK = "\\\\?\\GLOBALROOT\\SystemRoot";
const WIN_QUERY = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress";
/** @param {{ realpath?: (p: string) => string, exists?: (p: string) => boolean, run?: typeof execFileSync }} [seams] test seams */
export const winProcessTable = ({ realpath = realpathSync.native, exists = existsSync, run = execFileSync } = {}) => {
  let root;
  // The resolved path may keep the \\?\ prefix; SystemRoot wants the plain drive path.
  try { root = realpath(WIN_ROOT_LINK).replace(/^\\\\\?\\/, ""); } catch (cause) { throw new Error(`no system PowerShell (${WIN_ROOT_LINK} does not resolve)`, { cause }); }
  const exe = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  if (!exists(exe)) throw new Error(`no system PowerShell (${exe})`);
  // That same root as SystemRoot, never the caller's: PowerShell needs it to start at all.
  const out = run(exe, ["-NoProfile", "-NonInteractive", "-Command", WIN_QUERY], { encoding: "utf8", env: { SystemRoot: root } });
  const rows = JSON.parse(out);
  return Array.isArray(rows) ? rows : [rows];
};
// A pid missing at the first step is unknown; a parent missing later is a system process: the chain ends.
const winRead = (table) => {
  const byPid = new Map(table.map((r) => [r.ProcessId, r]));
  let first = true;
  return (p) => {
    const row = byPid.get(p);
    const isFirst = first;
    first = false;
    if (row) return { ppid: row.ParentProcessId, cmd: row.CommandLine || row.Name || "" };
    if (isFirst) throw new Error(`pid ${p} is not in the process table`);
    return { ppid: 0, cmd: "" };
  };
};

export function agentAncestry({ pid = process.pid, readProc = null, maxDepth = 40, hasProc = existsSync("/proc/self/stat"), ps = psOutput, platform = process.platform, winTable = winProcessTable } = {}) {
  let read = readProc;
  if (!read && platform === "win32") {
    try { read = winRead(winTable()); } catch { return { agent: false, unknown: true }; }
  }
  read ??= hasProc ? procRead : psRead(ps);
  let cur = pid;
  for (let i = 0; i < maxDepth && cur > 1; i += 1) {
    let info;
    try { info = read(cur); } catch { return { agent: false, unknown: true }; }
    // HU-5662: kj's own command line (`kj agents set solomon agy`) names agents; it is read
    // only for its parent, and the search starts at that parent.
    const self = cur === pid;
    if (!self && info?.cmd && AGENT_PROC.test(info.cmd)) return { agent: true, match: info.cmd.slice(0, 80) };
    if (!Number.isFinite(info?.ppid) || info.ppid === cur) break;
    cur = info.ppid;
  }
  return { agent: false };
}

/** Layers 1 to 3: throws when `what` runs inside an agent session. */
export function refuseAgentSession(what, { env = process.env, tty = process.stdout.isTTY, ancestry = {} } = {}) {
  if (env.CLAUDECODE || env.KJ_NON_INTERACTIVE === "1" || !tty) {
    throw new Error(`${what} es un acto humano: córrelo desde TU terminal, fuera de una sesión de agente (ADR 0009)`);
  }
  const anc = agentAncestry(ancestry);
  // KJC-TSK-1084: fail closed. Nothing else stops a human act any more (the
  // Sentinel does not read its text), so an ancestry that cannot be read is no pass.
  if (anc.unknown) {
    throw new Error(`${what} es un acto humano y no se pudo comprobar la ascendencia de procesos — córrelo desde TU terminal (ADR 0009)`);
  }
  if (anc.agent) {
    throw new Error(`${what} es un acto humano y este proceso desciende de un agente (${anc.match}) — ni con pty falso ni con el entorno limpio (ADR 0009)`);
  }
}

// The answer comes from the process's REAL tty (not stdin, which an attacker
// feeds through a pipe): /dev/tty (CONIN$ on Windows) only exists with a controlling terminal.
export const ttyDevice = (platform = process.platform) => (platform === "win32" ? "CONIN$" : "/dev/tty");
const ttyOutDevice = (platform) => (platform === "win32" ? "CONOUT$" : "/dev/tty");
const TTY_FS = { openSync, readSync, writeSync, closeSync };

// KJC-BUG-0651: the code goes to the terminal it is read from, written
// synchronously before the read blocks; stdout may be a pipe that never shows it.
export function readTty(what, nonce, { platform = process.platform, fs = TTY_FS } = {}) {
  try {
    const out = fs.openSync(ttyOutDevice(platform), "w");
    fs.writeSync(out, `${what}: teclea "${nonce}" para confirmar que eres humano: `);
    fs.closeSync(out);
    const buf = Buffer.alloc(64);
    const fd = fs.openSync(ttyDevice(platform), "r");
    const n = fs.readSync(fd, buf, 0, 64);
    fs.closeSync(fd);
    return buf.toString("utf8", 0, n).trim();
  } catch {
    return null;
  }
}

/**
 * Layer 4: a random nonce typed back. A blind feeder does not know the code;
 * automating its reading takes an expect driver, which is premeditation.
 * @param {string} what
 * @param {(nonce: string) => string|null} [confirm] test seam
 */
export function confirmHuman(what, confirm = null) {
  const nonce = randomBytes(3).toString("hex");
  const answer = confirm ? confirm(nonce) : readTty(what, nonce);
  if (answer !== nonce) throw Object.assign(new Error(`${what}: confirmación humana fallida (esperaba "${nonce}") — ADR 0009`), { typed: describeTyped(answer, nonce) });
}

/**
 * KJC-TSK-0966 (HUM-C, ADR 0018): the CLOSED catalog of human acts. Every
 * command that changes who governs, or that destroys work, is listed here and
 * runs through this module; an architecture test fails on a module of the
 * catalog that skips it and on a writer of governance files that is not here.
 * `module` names the file that implements the act; `pending` names the card
 * that will, for acts the ADR declares and kj does not have yet.
 */
export const HUMAN_ACTS = Object.freeze({
  "supervisor-seal": { label: "harden --commit", module: "src/harden/supervisor-commit.js" },
  "rules-approve": { label: "kj rules approve", module: "src/commands/rules-approve.js" },
  "phone-enroll": { label: "kj identity enroll-phone", module: "src/commands/identity.js" },
  "handoff-run": { label: "kj handoff run", module: null, pending: "KJC-TSK-0968" },
  "security-level-down": { label: "kj security normal", module: "src/harden/security-level.js" },
  // KJC-TSK-1385 (ADR 0045): the agent may tighten a rule; only the human loosens one.
  "gates-loosen": { label: "kj gates set (aflojar una regla)", module: "src/commands/gates.js" },
  // KJC-TSK-1402 (ADR 0037): a merge past its required checks passes main-guard only with this.
  "main-guard-except": { label: "kj main-guard-except", module: "src/commands/main-guard-except.js" },
  // HU-5833 (ADR 0087): a step the card's table refuses runs once only with this.
  "step-except": { label: "kj step-except", module: "src/commands/step-except.js" },
  // HU-3773 (ADR 0051): pinning or releasing a hook step replaces a quality step.
  "hooks-set": { label: "kj hooks set|unset", module: "src/commands/hooks.js" },
  // HU-4894 (ADR 0018): the panel is the person's, an agent never changes its own reviewer.
  // HU-4905: it decides who reviews and arbitrates, so it is in CRITICAL_ACTS too.
  "agents-set": { label: "kj agents set", module: "src/commands/agents.js" },
  // HU-4188 (ADR 0057): only a person approves a version for publishing and tags it.
  "release-approve": { label: "kj release approve", module: "src/commands/release-approve.js" },
  // HU-4897 (ADR 0015): a standing exception lifts a gate, so only a person grants it.
  "policy-grant": { label: "kj policy grant", module: "src/commands/policy.js" },
  "trust-approve": { label: "kj trust --approve", module: "src/commands/trust.js" },
});

/**
 * KJC-TSK-1654 (ADR 0060): the acts that change who governs. At `critical` only these are signed
 * on the phone; the rest of the catalog is confirmed at the person's terminal. `max` signs them all.
 */
export const CRITICAL_ACTS = Object.freeze(new Set(["phone-enroll", "security-level-down", "gates-loosen", "main-guard-except", "step-except", "policy-grant", "agents-set"]));

function traced(act, step, outcome, projectDir, fn, logOk = false) {
  try { fn(); } catch (err) { logAct({ act, step, outcome, reason: err.typed ? typedReason(err.typed) : err.message, projectDir }); throw err; }
  if (logOk) logAct({ act, step, outcome: "ok", projectDir });
}

export const actIdOf = (label) => Object.keys(HUMAN_ACTS).find((id) => HUMAN_ACTS[id].label === label) ?? label;

/** HU-4306: labels of the acts this process got past the refusal of; read once the command ends. */
export const attempted = new Set();

/**
 * The one mechanism, by catalog id: `refuse` (layers 1 to 3) and `confirm`
 * (layer 4), apart because an act may check things in between (the seal looks
 * at the stage before asking for the nonce). `humanAct` runs both.
 * @param {keyof typeof HUMAN_ACTS} id
 */
export function humanActOf(id) {
  const act = HUMAN_ACTS[id];
  if (!act) throw new Error(`"${id}" is not in the catalog of human acts (src/harden/human-act.js, ADR 0018)`);
  return {
    label: act.label,
    // HU-4306: an act that passed the refusal is one this process is carrying out; cli.js closes
    // its handoffs only if the command then ends well.
    refuse: (opts = {}) => {
      traced(id, "refused to an agent session", "refused", opts.projectDir, () => refuseAgentSession(act.label, opts));
      attempted.add(act.label);
    },
    confirm: (confirm = null, { projectDir } = {}) => traced(id, "confirmation typed", "failed", projectDir, () => confirmHuman(act.label, confirm), true),
  };
}

export function humanAct(id, { env, tty, ancestry, confirm, projectDir } = {}) {
  const act = humanActOf(id);
  act.refuse({ env, tty, ancestry, projectDir });
  act.confirm(confirm, { projectDir });
}
