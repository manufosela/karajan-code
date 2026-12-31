import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { execa } from "execa";
import { KILL_SIGNAL, killTree, newCall } from "./kill-tree.js";

const CLOSE_MS = 2000; // how long kj waits for the output of a command to close, once it has killed what the command started

/** Kills the subprocess and all it started. Returns the stderr suffix of what may still run: what kj could not kill, and whoever holds its output open, which kj may not have found. */
async function killChild(subprocess, call) {
  let left = subprocess.pid ? killTree(subprocess, call) : "";
  try {
    // execa 9 only accepts an Error as the second argument of kill(); it escalates to SIGKILL by itself.
    subprocess.kill(KILL_SIGNAL);
  } catch (error) {
    left += `; kill failed: ${error.message}`;
  }
  // execa's promise settles once the command has ended and nobody holds its output open.
  const held = subprocess.pid && await Promise.race([subprocess.then(() => false, () => false), sleep(CLOSE_MS, true, { ref: false })]);
  if (held) left += "; something it started still holds its output open";
  // Held open, they would never let kj go on, nor end.
  for (const stream of subprocess.stdio ?? []) stream?.destroy();
  return left;
}

function setupOutputStreaming(subprocess, onOutput, partialOutputFlushMs) {
  const flushMs = Number(partialOutputFlushMs) > 0 ? Number(partialOutputFlushMs) : 2000;
  const streams = {};
  const makeHandler = (stream) => {
    const state = { partial: "", dirty: false };
    streams[stream] = state;
    return (chunk) => {
      state.partial += chunk.toString();
      const lines = state.partial.split(/\r\n|\n|\r/);
      state.partial = lines.pop() ?? "";
      state.dirty = state.partial.length > 0;
      for (const line of lines) {
        if (line) onOutput({ stream, line });
      }
    };
  };

  const flushPartials = () => {
    for (const [stream, state] of Object.entries(streams)) {
      if (!state.dirty || !state.partial) continue;
      onOutput({ stream, line: state.partial });
      state.partial = "";
      state.dirty = false;
    }
  };

  if (subprocess.stdout) subprocess.stdout.on("data", makeHandler("stdout"));
  if (subprocess.stderr) subprocess.stderr.on("data", makeHandler("stderr"));
  const flushInterval = setInterval(flushPartials, flushMs);
  flushInterval.unref?.();

  subprocess.finally(() => {
    flushPartials();
    clearInterval(flushInterval);
  });
}

/**
 * KJC-TSK-1274: the two limits of a run, without output (heard() starts it again) and in all. A non-positive or non-numeric
 * value turns one off. `reached` aborts only once, with the first one reached as its reason: from then on the other is void.
 */
function watchLimits({ silenceTimeoutMs, timeout }) {
  const [limit, timers] = [new AbortController(), {}];
  const start = (name, ms, message) => {
    clearTimeout(timers[name]);
    if (Number.isFinite(ms) && ms > 0) timers[name] = setTimeout(() => limit.abort(message), ms);
  };
  const heard = () => start("silence", Number(silenceTimeoutMs), `Command killed after ${Number(silenceTimeoutMs)}ms without output`);
  heard();
  start("total", Number(timeout), `Command timed out after ${timeout}ms`);
  return { reached: limit.signal, heard, clear: () => Object.values(timers).forEach((timer) => clearTimeout(timer)) };
}

/** What a thrown run reports: exit 1 with every detail execa gave, never an empty message. */
function thrownResult(error, stdoutAccum) {
  const details = [error?.shortMessage, error?.originalMessage, error?.stderr, error?.stdout, error?.message]
    .filter(Boolean)
    .join("\n");
  return {
    exitCode: 1,
    stdout: error?.stdout || stdoutAccum,
    stderr: details || String(error),
    signal: error?.signal || null
  };
}

export async function runCommand(command, args = [], options = {}) {
  const { timeout, onOutput, silenceTimeoutMs, partialOutputFlushMs, ...rest } = options;
  // Detach stdin unless the caller provides input (e.g. Codex uses input: prompt).
  // Without this, a subprocess prompting for input hangs forever since there is no TTY.
  if (!rest.stdin && !rest.input) rest.stdin = "ignore";
  const call = newCall();
  const subprocess = execa(command, args, { reject: false, ...rest, env: { ...rest.env, [call.mark]: "1" } });
  subprocess.once?.("exit", () => { call.endedAt = process.uptime(); }); // from then on its pid may be another process's

  let stdoutAccum = "";
  const limits = watchLimits({ silenceTimeoutMs, timeout });
  // A child that the kill did not end may never end, so the run waits for the kill and not for the child.
  const killed = once(limits.reached, "abort").then(() => killChild(subprocess, call));
  subprocess.stdout?.on("data", (chunk) => {
    stdoutAccum += chunk.toString();
    limits.heard();
  });
  subprocess.stderr?.on("data", limits.heard);
  if (onOutput) setupOutputStreaming(subprocess, onOutput, partialOutputFlushMs);

  const result = await Promise.race([subprocess, killed]).catch((error) => thrownResult(error, stdoutAccum));
  const left = limits.reached.aborted ? await killed : null;
  limits.clear();
  if (left === null) return enrichResult(result, stdoutAccum);
  // `leftRunning`: something it started may still run, so no other should take its turn.
  return { exitCode: 143, stdout: stdoutAccum, stderr: `${limits.reached.reason}${left}`, timedOut: true, leftRunning: left !== "", signal: KILL_SIGNAL };
}

/**
 * execa with reject:false RESOLVES (does not throw) on a spawn
 * failure — ENOENT (binary not in PATH), EACCES, etc. The result
 * then carries exitCode null/undefined, an empty stderr, and the
 * real cause only in `code` / `shortMessage`. Surface it: a missing
 * agent CLI used to fail with a completely empty error message,
 * leaving the user with "coder failed" and no idea what to install.
 */
function spawnFailedResult(result, stdoutAccum) {
  const code = result.code ? ` (${result.code})` : "";
  const reason = result.shortMessage || result.message || `spawn failed${code}`;
  return {
    ...result,
    exitCode: 1,
    stdout: result.stdout || stdoutAccum,
    stderr: result.stderr || reason,
    spawnError: result.code || true,
  };
}

function enrichResult(result, stdoutAccum) {
  if (result.failed && result.exitCode == null && !result.signal) return spawnFailedResult(result, stdoutAccum);

  const killed = result.killed || !!result.signal;
  const signal = result.signal || null;

  if (killed && !result.stderr) {
    return {
      ...result,
      stdout: result.stdout || stdoutAccum,
      stderr: signal
        ? `Process killed by signal ${signal}`
        : "Process was killed externally",
      signal
    };
  }

  return result;
}
