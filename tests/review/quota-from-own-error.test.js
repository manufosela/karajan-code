import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { arbitrateThreadDispute } from "../../src/review/solomon-arbitration.js";
import { isAuthFailure, isQuotaExhausted } from "../../src/review/reviewer-fallback.js";
import { notebookCommand } from "../../src/commands/notebook.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const banner = "OpenAI Codex v0.114.0 (research preview)\n--------\nworkdir: /tmp/repo\nmodel: MARKER-model\n--------";
const stderr = (prompt, own) => `${banner}\nuser\n${prompt}\n${own}`;
const other = "stream disconnected: invalid schema";
const verdict = { ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "ok", confidence: 0.9 }) };
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-hu6307-")); });
afterEach(() => { process.exitCode = undefined; rmSync(dir, { recursive: true, force: true }); });

function review(text, own) {
  const calls = [];
  const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex", fallback: { provider: "agy" } } } };
  const run = runOneShotReview({ diff: `diff --git a/x.js b/x.js\n+${text}\n`, config, projectDir: dir, hostAgent: "claude", logger: createNoopLogger(), persist: false,
    candidateStatusFn: async () => [{ name: "agy", installed: true, authenticated: true }],
    createAgentFn: (provider) => ({ reviewTask: async ({ prompt }) => { calls.push(provider); return provider === "codex" ? { ok: false, error: stderr(prompt, own) } : verdict; } }),
  });
  return { calls, run };
}

it("review keeps the real failure when quota words occur only in the echoed diff", async () => {
  const { calls, run } = review("usage limit quota rate limit", other);
  const error = await run.catch((e) => e);
  expect(calls).toEqual(["codex"]);
  expect(error.message).toContain(other);
});

it("review does not suggest sign-in for authentication words only in the echoed diff", async () => {
  const { calls, run } = review("401 unauthorized sign in again", other);
  const error = await run.catch((e) => e);
  expect(calls).toEqual(["codex"]);
  expect(error.message).toContain(other);
  expect(error.message.split(other).at(-1)).not.toMatch(/login|log in|sign in/i);
});

it("review hands a real usage limit to its configured backup", async () => {
  const { calls, run } = review("MARKER_REVIEW_DIFF", "You've hit your usage limit");
  expect(await run).toMatchObject({ verdict: "approved", reviewer: "agy" });
  expect(calls).toEqual(["codex", "agy"]);
});

it("review suggests signing in for a genuinely revoked token", async () => {
  const { run } = review("MARKER_REVIEW_DIFF", "token was revoked");
  const error = await run.catch((e) => e);
  expect(error.message).toMatch(/login|log in|sign in/i);
});

it("review does not suggest a network or sandbox problem from the echoed diff", async () => {
  const { run } = review("stream disconnected network error", "invalid schema: field x");
  const error = await run.catch((e) => e);
  expect(error.message).toContain("invalid schema: field x");
  expect(error.message).not.toMatch(/sandboxed shell|could not reach its service|unsandboxed shell/i);
});

it("review suggests a network or sandbox problem for its own network failure", async () => {
  const { run } = review("MARKER_REVIEW_DIFF", "stream disconnected: network error");
  const error = await run.catch((e) => e);
  expect(error.message).toMatch(/sandboxed shell|could not reach its service|unsandboxed shell/i);
});

it("Solomon does not hand an unrelated failure to a backup for quota in its echoed prompt", async () => {
  writeFileSync(join(dir, "x.js"), "export const x = 1;\n");
  const calls = [];
  const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "agy" }, solomon: { provider: "codex", fallback: { provider: "opencode" } } } };
  const result = await arbitrateThreadDispute({ config, projectDir: dir, logger: createNoopLogger(), hostAgent: "claude", thread: { path: "x.js", line: 1, author: "agy", body: "usage limit quota" }, position: "MARKER_POSITION",
    detectAgents: async () => ["codex", "agy", "opencode"].map((name) => ({ name, available: true })),
    createAgentFn: (provider) => ({ reviewTask: async ({ prompt }) => { calls.push(provider); return provider === "codex" ? { ok: false, error: stderr(prompt, other) } : { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_REASON" }) }; } }),
  }).catch((e) => e);
  expect(calls).toEqual(["codex"]);
  expect(result.message).toContain(other);
});

async function notebook(own) {
  execFileSync("git", ["init", "-q", dir]);
  const card = { huId: "HU-6307", tier: "standard", section: "Discuss usage limit and quota", acceptanceTests: [] };
  let receivedPrompt;
  const result = await notebookCommand({
    config: { projectDir: dir, roles: { coder: { provider: "codex" }, reviewer: { provider: "claude" }, solomon: { provider: "agy" } } },
    logger: createNoopLogger(), flags: { card: card.huId },
    deps: { resolveCardContext: async () => card, assertAgentsAvailable: async () => {},
      createAgent: () => ({ reviewTask: async ({ prompt }) => { receivedPrompt = prompt; return { ok: false, error: stderr(prompt, own) }; } }) },
  });
  return { result, receivedPrompt };
}

it("notebook reports an unrelated failure rather than quota from its echoed prompt", async () => {
  const { result, receivedPrompt } = await notebook(other);
  expect(receivedPrompt).toMatch(/usage limit and quota/);
  expect(result.error).toMatch(/failed/i);
  expect(result.error).not.toMatch(/out of quota|hit its usage limit/i);
});

it("notebook reports the agent's own usage limit as quota exhaustion", async () => {
  const { result, receivedPrompt } = await notebook("You've hit your usage limit");
  expect(receivedPrompt).toMatch(/usage limit and quota/);
  expect(result.error).toMatch(/out of quota|hit its usage limit/i);
});

it("keeps a real limit even when more telemetry events follow it", () => {
  const telemetry = '{"type":"token_count","rate_limits":{"primary":{"used_percent":3}}}';
  expect(isQuotaExhausted(`${telemetry}\nYou've hit your usage limit\n${telemetry}\n{"type":"done"}`)).toBe(true);
  expect(isQuotaExhausted(`${telemetry}\n${other}\n${telemetry}`)).toBe(false);
});

it("prefers an explicit own quota error over an adjacent 401", () => {
  const error = stderr("MARKER_PROMPT", "401 Unauthorized\nYou've hit your usage limit");
  expect(isQuotaExhausted(error)).toBe(true);
  expect(isAuthFailure(error)).toBe(false);
});
