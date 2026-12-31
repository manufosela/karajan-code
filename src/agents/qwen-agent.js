import { BaseAgent } from "./base-agent.js";
import { resolveBin } from "./resolve-bin.js";
import { timeoutOf } from "./call-limits.js";

/**
 * Extract `usageMetadata` (with `cachedContentTokenCount`) from stdout. qwen emits
 * it in its JSON response (`--output-format json`, used in reviewTask). When
 * absent, returns null so the caller leaves `cached_tokens` undefined
 * (= unmeasured, distinct from a measured 0).
 */
function extractUsage(text) {
  if (!text) return null;
  const candidates = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t.startsWith("{") || t.startsWith("[")) candidates.push(t);
  }
  candidates.push(text.trim());
  for (const candidate of candidates) {
    let obj;
    try { obj = JSON.parse(candidate); } catch { continue; }
    const meta = obj?.usageMetadata ?? obj?.usage_metadata ?? obj?.response?.usageMetadata;
    if (!meta || typeof meta.promptTokenCount !== "number") continue;
    return {
      tokens_in: meta.promptTokenCount,
      tokens_out: meta.candidatesTokenCount ?? 0,
      cached_tokens: meta.cachedContentTokenCount ?? 0
    };
  }
  return null;
}

/**
 * Qwen Code (@qwen-code/qwen-code, binary `qwen`) — KJC-TSK-0665.
 *
 * Headless interface: prompt on stdin, `--output-format json`, `--model`.
 * Cloud-backed and free with a Qwen account. HU-6020: it used to inherit from the
 * adapter of the Gemini CLI, retired with that CLI; it now owns its run.
 */
export class QwenAgent extends BaseAgent {
  // qwen has no workspace-trust gate. execa merges this object over process.env,
  // so the explicit undefined REMOVES a stale GEMINI_CLI_TRUST_WORKSPACE from the
  // child even when the parent shell exported it.
  get spawnEnv() { return { GEMINI_CLI_TRUST_WORKSPACE: undefined }; }

  async runTask(task) {
    return this._exec(task, this.getRoleModel(task.role || "coder"), "run");
  }

  async reviewTask(task) {
    return this._exec(task, this.getRoleModel(task.role || "reviewer"), "review");
  }

  async _exec(task, model, mode) {
    // KJC-BUG-0121: the prompt NEVER travels as a CLI argument (a solomon prompt
    // embeds the full diff and blows past the per-argument limit, E2BIG): qwen
    // reads it from stdin in headless mode.
    const args = [];
    if (mode === "review") args.push("--output-format", "json");
    if (model) args.push("--model", model);
    const res = await this.runCommand(resolveBin("qwen"), args, {
      input: task.prompt,
      env: this.spawnEnv,
      onOutput: task.onOutput,
      silenceTimeoutMs: task.silenceTimeoutMs,
      timeout: task.timeoutMs
    });
    const usage = extractUsage(res.stdout) ?? extractUsage(res.stderr);
    return { ok: res.exitCode === 0, output: res.stdout, error: res.stderr, exitCode: res.exitCode, ...usage, ...timeoutOf(res) };
  }
}
