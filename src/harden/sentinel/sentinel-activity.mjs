// kj sentinel host trace (KJC-TSK-1434, ADR 0048), managed by `kj harden`.
// The hooks that already run on every tool call note the host agent at work in
// its lane, so kj stage can show it: a start (then a beat at most once a
// minute) with the kind of tool, each subagent it opens and closes, and its end
// when the turn stops. Names only: never a tool's input. Never blocks, never throws.
// Copied byte for byte into .karajan/harness.
import process from "node:process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const BEAT_MS = 60 * 1000;
const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);
const AGENT = "claude"; // the Sentinel's hooks are Claude Code's (sentinel-hooks.js)

/** The kind of tool, as the stage tells it: an MCP tool by its server and tool. */
const kindOf = (tool) => {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(String(tool));
  return (mcp ? mcp[1] + " " + mcp[2] : String(tool)).slice(0, 60);
};

/**
 * The trace lines a hook adds and the beats after it. `beats` is {sessionId:
 * last start ms}; `phase` is "pre" (before a tool), "post" (after it), "stop", "open" or "close".
 */
export function hostTrace(beats, call, phase, now) {
  const sid = String(call?.session_id ?? "default");
  const next = { ...beats };
  const lines = [];
  // HU-4745: presence, kept apart from the work beat. "open" (session start, a prompt) at most
  // once a minute, with the host's pid; "close" when the session ends.
  const seen = `open:${sid}`;
  if (phase === "open") {
    if (seen in next && now - next[seen] < BEAT_MS) return { lines, beats: next };
    const pid = Number.isInteger(call?.host_pid) ? { pid: call.host_pid } : {};
    next[seen] = now;
    return { lines: [{ agent: AGENT, role: "host", phase: "open", id: sid, ...pid }], beats: next };
  }
  if (phase === "close") {
    delete next[seen];
    delete next[sid];
    return { lines: [{ agent: AGENT, role: "host", phase: "close", id: sid }], beats: next };
  }
  if (phase === "stop") {
    if (sid in next) lines.push({ agent: AGENT, role: "host", phase: "end", id: sid });
    delete next[sid];
    return { lines, beats: next };
  }
  const tool = call?.tool_name;
  if (phase === "pre" && (!(sid in next) || now - next[sid] >= BEAT_MS)) {
    lines.push({ agent: AGENT, role: "host", phase: "start", id: sid, tool: kindOf(tool) });
    next[sid] = now;
  }
  if (SUBAGENT_TOOLS.has(tool)) {
    const kind = String(call?.tool_input?.subagent_type || "general-purpose").slice(0, 40);
    lines.push({ agent: AGENT, role: "subagent", phase: phase === "pre" ? "start" : "end", id: String(call?.tool_use_id ?? sid), kind });
  }
  return { lines, beats: next };
}

// [top-level, common git dir] of the work tree at `dir`.
const gitWhere = (dir) => execFileSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");

// HU-4110 (ADR 0034 item 1): a Bash call's target dir, `git -C <dir>` or `--prefix <dir>`.
const BASH_TARGET = /(?:^|[\s;&|(])(?:git\s+-C|--prefix)(?:\s+|=)([^\s;&|()'"]+)/;
/** The path a call touches: an edit's file, a Bash git -C / --prefix target, else its cwd. */
const placeOf = (call) => {
  const input = call?.tool_input ?? {};
  const cwd = typeof call?.cwd === "string" && isAbsolute(call.cwd) ? call.cwd : null;
  const bash = call?.tool_name === "Bash" ? BASH_TARGET.exec(String(input.command ?? ""))?.[1] : null;
  const path = input.file_path || input.notebook_path || bash;
  if (typeof path !== "string") return cwd;
  if (isAbsolute(path)) return path;
  return cwd ? resolve(cwd, path) : null;
};
/** The deepest existing directory at or above `p` (a file not written yet resolves to its folder). */
const dirOf = (p) => {
  let d = p;
  while (!(existsSync(d) && statSync(d).isDirectory()) && dirname(d) !== d) d = dirname(d);
  return d;
};

/**
 * HU-3809, HU-4110: the lane of the path the call touches (see placeOf), when it is a work tree
 * of the same repository as `root`; otherwise `root`. Another repository never receives this trace.
 */
export function laneOf(root, call) {
  const place = placeOf(call);
  if (!place) return root;
  try {
    const [top, common] = gitWhere(dirOf(place));
    return top && common === gitWhere(root)[1] ? top : root;
  } catch { return root; } // not in a git work tree: the root's trace
}

// HU-4756: what runs between the host and the guard is the hook itself: its sh -c (which does not
// exec the guard) and the node running kj-hook or `kj sentinel hook`. Each names the guard in its
// command line; the host, or a shell or node of the user's, does not. The host is the first above.
const HOOK_LAYER = /kj-hook|sentinel hook|\.karajan[\\/]harness|presence\.mjs/;

/** One process's parent and command line: /proc on Linux, ps elsewhere; throws when neither answers. */
const readProcess = (p) => {
  try {
    const stat = readFileSync(`/proc/${p}/stat`, "utf8");
    const cmd = readFileSync(`/proc/${p}/cmdline`, "utf8").replaceAll("\0", " ");
    return { ppid: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]), cmd };
  } catch {
    const [ppid, ...cmd] = execFileSync("ps", ["-o", "ppid=", "-o", "args=", "-p", String(p)], { encoding: "utf8" }).trim().split(/\s+/);
    return { ppid: Number(ppid), cmd: cmd.join(" ") };
  }
};

/** The host's pid: climbs from `from` past the hook's own processes; undefined when the chain cannot be read. */
export function hostPid({ from = process.ppid, read = readProcess, maxDepth = 12 } = {}) {
  let cur = from;
  try {
    for (let i = 0; i < maxDepth && cur > 1; i++) {
      const { ppid, cmd } = read(cur);
      if (!HOOK_LAYER.test(cmd)) return cur;
      cur = ppid;
    }
  } catch { /* no /proc and no ps (Windows): the stage gets no pid rather than a wrong one */ }
  return undefined;
}

/** Writes what `hostTrace` says into the lane the call works in (else `rootDir`); any failure is swallowed. */
export function traceHost(rootDir, call, phase, now = Date.now()) {
  // The user's switch for the whole Sentinel: off, the guards note nothing either.
  if (process.env.KJ_SENTINEL_OFF === "1") return;
  // KJC-BUG-0589: a session kj launched (its role in KJ_POLICY_ROLE, claude-agent.js) is not the
  // host: kj already traces it in that role, and noting it here drew a second host beside it.
  if (process.env.KJ_POLICY_ROLE) return;
  const root = laneOf(rootDir, call);
  try {
    const dir = join(root, ".karajan", "harness");
    const beatsFile = join(dir, "host-beats.json");
    let beats = {};
    try { beats = JSON.parse(readFileSync(beatsFile, "utf8")); } catch { /* first call of the lane */ }
    // HU-4745: the host's pid, so the stage can tell a session still open (HU-4756: not the hook's sh).
    const { lines, beats: after } = hostTrace(beats, phase === "open" ? { ...call, host_pid: hostPid() } : call, phase, now);
    if (!lines.length) return;
    // KJC-BUG-0527: the activity trace goes to .karajan/traces; the beats stay in harness (Sentinel state).
    const traces = join(root, ".karajan", "traces");
    mkdirSync(dir, { recursive: true });
    mkdirSync(traces, { recursive: true });
    const at = new Date(now).toISOString();
    appendFileSync(join(traces, "agent-activity.jsonl"), lines.map((l) => JSON.stringify({ at, ...l }) + "\n").join(""));
    writeFileSync(beatsFile, JSON.stringify(after));
  } catch { /* the trace is for the stage: it never stops a tool call */ }
}

// KJC-TSK-1825: what starts a test run, after optional VAR=value words and an optional npx/bunx.
const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const ALONE = new Set(["vitest", "jest", "pytest", "phpunit"]);
const WITH_TEST = new Set(["playwright", "go", "cargo", "make", "mvn", "gradle", "./gradlew"]);

/** Whether one shell segment's words start with a test runner. */
const runsTests = (words) => {
  let i = 0;
  while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) i++;
  if (words[i] === "npx" || words[i] === "bunx") i++;
  const [first = "", second, third = ""] = words.slice(i);
  if (ALONE.has(first)) return true;
  if (PKG_MANAGERS.has(first)) return second === "test" || (second === "run" && /^test(?::\S+)?$/.test(third));
  if (WITH_TEST.has(first)) return second === "test";
  if (/^python3?$/.test(first)) return second === "-m" && (third === "pytest" || third === "unittest");
  return first === "node" && second === "--test";
};

/** Whether a command runs the tests: one of its segments (split on newlines, ; & | and parentheses) starts with a runner. */
const isTestCommand = (command) => String(command ?? "").split(/[\n;&|()]/)
  .some((segment) => runsTests(segment.trim().split(/\s+/).filter(Boolean)));

const RED_COUNT = /\b[1-9]\d*\s+(?:failed|failing|failures|errors)\b/i;
const RED_LINE = /^\s*(?:FAIL|FAILED|not ok)\b/m;
const GREEN_COUNT = /\b\d+\s+(?:passed|passing)\b/i;
const GREEN_LINE = /^\s*(?:ok|OK|PASS)\b/m;

/** The outcome a summary names: red on any failure, green on passes only, else null (never guessed). */
const summaryOutcome = (text) => {
  if (RED_COUNT.test(text) || RED_LINE.test(text)) return "red";
  if (GREEN_COUNT.test(text) || GREEN_LINE.test(text)) return "green";
  return null;
};

/**
 * KJC-TSK-1825: "red" or "green" when a Bash call ran the project's tests, else null. Pure.
 * KJC-TSK-1853: "running" before it runs them (PreToolUse).
 */
export function testRun(call) {
  if (call?.tool_name !== "Bash" || call.is_interrupt) return null;
  if (!isTestCommand(call.tool_input?.command)) return null;
  if (call.hook_event_name === "PreToolUse") return "running";
  if (call.hook_event_name === "PostToolUseFailure" || call.error !== undefined) return "red";
  const { stdout = "", stderr = "" } = call.tool_response ?? {};
  return summaryOutcome(`${stdout}\n${stderr}`);
}

/**
 * KJC-TSK-1825: one line `{ at, outcome, id }` in <lane>/.karajan/traces/tests.jsonl for a test run,
 * the lane from laneOf as traceHost does. Not silenced by KJ_POLICY_ROLE: kj's own coder runs the
 * tests too. Never throws.
 */
export function traceTestRun(rootDir, call, now = Date.now()) {
  if (process.env.KJ_SENTINEL_OFF === "1") return;
  try {
    const outcome = testRun(call);
    if (!outcome) return;
    const traces = join(laneOf(rootDir, call), ".karajan", "traces");
    mkdirSync(traces, { recursive: true });
    const line = { at: new Date(now).toISOString(), outcome, id: String(call?.session_id ?? "default") };
    appendFileSync(join(traces, "tests.jsonl"), JSON.stringify(line) + "\n");
  } catch { /* the trace is for the stage: it never stops a tool call */ }
}
