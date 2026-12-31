import { BaseAgent } from "./base-agent.js";
import { resolveBin } from "./resolve-bin.js";
import { timeoutOf } from "./call-limits.js";

/**
 * Extract OpenAI-style `usage` from OpenCode stdout. With `--format json`
 * (used in reviewTask) the CLI emits a JSON document; with LiteLLM-backed
 * runs that document carries `usage.prompt_tokens_details.cached_tokens`.
 *
 * Accepts the whole payload, individual lines, or array elements with a
 * nested `usage` object. Returns `{tokens_in, tokens_out, cached_tokens}`
 * or null (= unmeasured).
 */
function extractOpenCodeUsage(text) {
  if (!text) return null;
  const candidates = [text.trim()];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("{") || t.startsWith("[")) candidates.push(t);
  }
  for (const candidate of candidates) {
    let obj;
    try { obj = JSON.parse(candidate); } catch { continue; }
    const usage = obj?.usage
      ?? obj?.result?.usage
      ?? (Array.isArray(obj) ? obj.find((e) => e?.usage)?.usage : null);
    if (!usage || typeof usage.prompt_tokens !== "number") continue;
    return {
      tokens_in: usage.prompt_tokens,
      tokens_out: usage.completion_tokens ?? 0,
      cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0
    };
  }
  return null;
}

/**
 * KJC-BUG-0358: with --format json opencode reports a failure as an error event
 * on stdout ({"type":"error","error":{"name","data":{"message"}}}) and leaves
 * stderr empty. Returns the message of the last one, or "" when there is no error event.
 */
function openCodeErrorEvent(stdout) {
  // HU-6138: the last error event is the one that ended the run; opencode 2 puts its text in error.message.
  let message = "";
  for (const line of String(stdout ?? "").split("\n")) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type !== "error") continue;
    message = event.error?.data?.message ?? event.error?.message ?? event.error?.name ?? "opencode reported an error";
  }
  return message;
}

// HU-6138: opencode 2 `run` cancels a form no one can answer (the first web search asks for its provider),
// the model goes on and finishes, and opencode still exits 1 with this as its last error.
const CANCELLED_INPUT = "Cancelled a request for input this run cannot answer: ";
const STDERR_ERROR_PREFIX = "Error: ";
const ANSI_SGR = /\x1b\[[0-9;]*m/g;

/** The last line of stderr that is not blank, colours aside: opencode's last error in the default format. */
function lastStderrError(stderr) {
  const lines = String(stderr ?? "").replace(ANSI_SGR, "").split("\n").map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return last.startsWith(STDERR_ERROR_PREFIX) ? last.slice(STDERR_ERROR_PREFIX.length).trim() : "";
}

/** HU-6138: the title of the request opencode cancelled when that alone ended the run with exit 1, else null. */
function cancelledRequest(res, jsonFormat) {
  if (res.exitCode !== 1) return null;
  const last = jsonFormat ? openCodeErrorEvent(res.stdout) : lastStderrError(res.stderr);
  return last.startsWith(CANCELLED_INPUT) ? last.slice(CANCELLED_INPUT.length).trim() : null;
}

export class OpenCodeAgent extends BaseAgent {
  async runTask(task) {
    const role = task.role || "coder";
    const model = this.getRoleModel(role);
    return this._exec(task, model, false);
  }

  async reviewTask(task) {
    const role = task.role || "reviewer";
    const model = this.getRoleModel(role);
    return this._exec(task, model, true);
  }

  async _exec(task, model, jsonFormat) {
    const args = ["run"];
    if (jsonFormat) args.push("--format", "json");
    if (model) args.push("--model", model);
    args.push(task.prompt);
    const res = await this.runCommand(resolveBin("opencode"), args, {
      onOutput: task.onOutput,
      silenceTimeoutMs: task.silenceTimeoutMs,
      timeout: task.timeoutMs
    });
    const usage = extractOpenCodeUsage(res.stdout) ?? extractOpenCodeUsage(res.stderr);
    const cancelled = cancelledRequest(res, jsonFormat);
    if (cancelled !== null) return this._finishedAfterCancel(res, cancelled, usage);
    const error = res.exitCode === 0 ? res.stderr : res.stderr || openCodeErrorEvent(res.stdout);
    return { ok: res.exitCode === 0, output: res.stdout, error, exitCode: res.exitCode, ...usage, ...timeoutOf(res) };
  }

  // HU-6138: the run did its work. kj code seals the panel only on exitCode === 0 and the usage counters
  // count exitCode !== 0 as a failure, so the finished run reports 0; the warning keeps opencode's exit 1.
  _finishedAfterCancel(res, request, usage) {
    this.logger?.warn?.(`opencode cancelled a request for input it could not answer ("${request}") and exited 1; the run finished, its work is kept`);
    return { ok: true, output: res.stdout, error: res.stderr, exitCode: 0, ...usage };
  }
}
