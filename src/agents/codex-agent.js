import { BaseAgent } from "./base-agent.js";
import { resolveBin } from "./resolve-bin.js";
import { timeoutOf } from "./call-limits.js";

/**
 * Try to extract an OpenAI-style `usage` JSON block from codex stdout.
 *
 * OpenAI's Chat Completions API exposes prompt-cache hits via
 * `usage.prompt_tokens_details.cached_tokens` (since Aug 2024). Codex
 * CLI doesn't surface this in its default footer, but newer flags or a
 * wrapper may emit a JSON `usage` line. We scan stdout line-by-line and
 * accept the first parseable object that carries `prompt_tokens`.
 *
 * Returns `{tokens_in, tokens_out, cached_tokens}` or null when absent.
 */
function extractJsonUsage(stdout) {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    const usage = obj?.usage ?? (typeof obj?.prompt_tokens === "number" ? obj : null);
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
 * Extract token usage from Codex CLI stdout. Two shapes are supported:
 *
 *   1. OpenAI-style JSON `usage` block (preferred):
 *      `{"usage":{"prompt_tokens":N,"completion_tokens":M,
 *                 "prompt_tokens_details":{"cached_tokens":C}}}`
 *      → `{tokens_in:N, tokens_out:M, cached_tokens:C}`.
 *
 *   2. Legacy "tokens used\n<number>" footer (codex's default total,
 *      no cache visibility) → `{tokens_in:0, tokens_out, cached_tokens:0}`.
 *
 * Returns null when neither shape is found.
 */
function extractCodexTokens(stdout) {
  if (!stdout) return null;
  const json = extractJsonUsage(stdout);
  if (json) return json;
  const match = stdout.match(/tokens?\s+used\s*\n\s*([\d,]+)/i);
  if (!match) return null;
  const total = Number(match[1].replaceAll(/,/g, ""));
  if (!Number.isFinite(total) || total <= 0) return null;
  return { tokens_in: 0, tokens_out: total, cached_tokens: 0 };
}

export class CodexAgent extends BaseAgent {
  async runTask(task) {
    const role = task.role || "coder";
    const model = this.getRoleModel(role);
    return this._exec(task, model, role);
  }

  async reviewTask(task) {
    const role = task.role || "reviewer";
    const model = this.getRoleModel(role);
    return this._exec(task, model, role, true);
  }

  async _exec(task, model, role, readOnly = role === "reviewer") {
    // KJC-BUG-0143 (campo, issue #1471): codex exec >= 0.146 rechaza
    // --full-auto ("unexpected argument"); el auto-approve moderno para un
    // coder que escribe es --sandbox workspace-write. Los CLIs antiguos no
    // conocen --sandbox: si lo rechazan, se reintenta con el flag legacy.
    const autoApprove = !readOnly && this.isAutoApproveEnabled(role);
    const res = await this._execOnce(task, model, { autoApprove, legacyAutoFlag: false, readOnly });
    // HU-5195, HU-5699: every reviewTask, whatever its role, runs with --sandbox read-only; there is no
    // retry without it (the user's config would decide), an old CLI fails loudly.
    if (!res.ok && readOnly && /unexpected argument '--sandbox'/.test(res.error || "")) {
      return { ...res, error: "codex CLI does not support --sandbox read-only, which a review requires: update the codex CLI" };
    }
    if (!res.ok && autoApprove && /unexpected argument '--sandbox'/.test(res.error || "")) {
      this.logger?.warn("codex CLI sin --sandbox — reintentando con el flag legacy --full-auto");
      return this._execOnce(task, model, { autoApprove, legacyAutoFlag: true, readOnly });
    }
    return res;
  }

  async _execOnce(task, model, { autoApprove, legacyAutoFlag, readOnly }) {
    const args = ["exec", "--skip-git-repo-check"];
    if (model) args.push("--model", model);
    if (autoApprove) {
      if (legacyAutoFlag) args.push("--full-auto");
      else args.push("--sandbox", "workspace-write");
    }
    if (readOnly) args.push("--sandbox", "read-only");
    args.push("-");
    const res = await this.runCommand(resolveBin("codex"), args, {
      onOutput: task.onOutput,
      silenceTimeoutMs: task.silenceTimeoutMs,
      timeout: task.timeoutMs,
      input: task.prompt,
      // TOR-A (KJC-TSK-0723): tournament lanes run the coder INSIDE the lane.
      cwd: task.cwd
    });
    const usage = extractCodexTokens(res.stdout);
    // HU-5414: the usage record names the model; codex's stderr banner says it when none was passed.
    const ran = model || /^model:\s*(\S+)/m.exec(res.stderr ?? "")?.[1] || null;
    return { ok: res.exitCode === 0, output: res.stdout, error: res.stderr, exitCode: res.exitCode, model: ran, ...usage, ...timeoutOf(res) };
  }
}
