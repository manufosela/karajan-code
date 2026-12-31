import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arbitrateTestDispute, arbitrateThreadDispute, runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { writeLoopReports } from "../../src/review/loop-stop-reports.js";
import { checkVerdict, saveVerdict } from "../../src/review/verdict-store.js";

const diff = "diff --git a/x.js b/x.js\n+const x = 1;\n";
const config = (session = {}, fallback) => ({ session, roles: {
  coder: { provider: "claude" }, reviewer: { provider: "codex" },
  solomon: { provider: "agy", ...(fallback ? { fallback } : {}) },
} });
const available = async () => ["claude", "codex", "agy", "opencode", "kimi"].map((name) => ({ name, available: true }));
const answer = { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_REASON" }) };
let dir;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6350-"));
  await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [{ id: "C1", category: "style", description: "naming" }] });
  const body = "MARKER_TEST_CONTENT\n";
  fs.mkdirSync(path.join(dir, "tests"));
  fs.writeFileSync(path.join(dir, "tests/example.test.js"), body);
  fs.mkdirSync(path.join(dir, ".karajan/harness/test-contract"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".karajan/harness/test-contract/HU-6350.json"), JSON.stringify({ card: "HU-6350", files: [{ path: "tests/example.test.js", sha256: createHash("sha256").update(body).digest("hex") }] }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function ask(kind, cfg, createAgentFn, logger = null) {
  const common = { config: cfg, logger, projectDir: dir, hostAgent: "claude", detectAgents: available, createAgentFn };
  if (kind === "review") return runSolomonArbitration({ ...common, diff, position: "MARKER_POSITION" });
  if (kind === "test") return arbitrateTestDispute({ ...common, card: { huId: "HU-6350" }, dispute: { by: "codex", target: "tests/example.test.js", position: "MARKER_POSITION" } });
  return arbitrateThreadDispute({ ...common, thread: { path: "tests/example.test.js", body: "MARKER_COMMENT" }, position: "MARKER_POSITION" });
}

describe("HU-6350 one-shot limits", () => {
  it.each(["review", "test", "thread"])("passes configured limits to Solomon for a %s dispute", async (kind) => {
    const reviewTask = vi.fn(async () => answer);
    await ask(kind, config({ max_agent_silence_minutes: 2, max_iteration_minutes: 7 }), () => ({ reviewTask }));
    expect(reviewTask).toHaveBeenCalledWith(expect.objectContaining({ silenceTimeoutMs: 120000, timeoutMs: 420000 }));
  });

  it.each([{}, { max_agent_silence_minutes: 0, max_iteration_minutes: -1 }, { max_agent_silence_minutes: "2", max_iteration_minutes: null }, { max_agent_silence_minutes: NaN, max_iteration_minutes: Infinity }])("uses defaults for absent or invalid limits: %j", async (session) => {
    const reviewTask = vi.fn(async () => answer);
    await ask("thread", config(session), () => ({ reviewTask }));
    expect(reviewTask).toHaveBeenCalledWith(expect.objectContaining({ silenceTimeoutMs: 1200000, timeoutMs: 1800000 }));
  });

  it("applies each default independently", async () => {
    const reviewTask = vi.fn(async () => answer);
    await ask("thread", config({ max_agent_silence_minutes: -1, max_iteration_minutes: 3 }), () => ({ reviewTask }));
    expect(reviewTask).toHaveBeenCalledWith(expect.objectContaining({ silenceTimeoutMs: 1200000, timeoutMs: 180000 }));
  });

  it("passes limits to every loop-stop report", async () => {
    const calls = [];
    await writeLoopReports({ contract: "MARKER_CONTRACT", loop: [], position: "MARKER_POSITION", shown: diff, hash: "a".repeat(64), solomon: "agy", config: config({ max_agent_silence_minutes: 2, max_iteration_minutes: 7 }), projectDir: dir, createAgentFn: (provider) => ({ reviewTask: async (args) => { calls.push({ provider, ...args }); return { ok: true, output: "MARKER_REPORT" }; } }) });
    expect(calls).toHaveLength(3);
    expect(calls).toEqual(expect.arrayContaining([expect.objectContaining({ provider: "agy", silenceTimeoutMs: 120000, timeoutMs: 420000 }), expect.objectContaining({ provider: "claude", silenceTimeoutMs: 120000, timeoutMs: 420000 }), expect.objectContaining({ provider: "codex", silenceTimeoutMs: 120000, timeoutMs: 420000 })]));
  });

  it("announces each arbiter before calling it and retries a timeout on the configured backup", async () => {
    const events = [];
    const logger = { info: (m) => events.push(String(m)), warn: (m) => events.push(String(m)) };
    const agents = [];
    const result = await ask("thread", config({ max_agent_silence_minutes: 2, max_iteration_minutes: 7 }, { provider: "opencode" }), (provider) => ({ reviewTask: async (args) => {
      events.push(`CALL ${provider}`); agents.push({ provider, args });
      return provider === "agy" ? { ok: false, timedOut: true, error: "Timed out after 2 minutes without output" } : answer;
    } }), logger);
    expect(result.solomon).toBe("opencode");
    expect(agents.map((a) => a.provider)).toEqual(["agy", "opencode"]);
    expect(agents[1].args).toEqual(expect.objectContaining({ silenceTimeoutMs: 120000, timeoutMs: 420000 }));
    expect(events.slice(0, events.indexOf("CALL agy")).join("\n")).toMatch(/solomon.*agy/i);
    expect(events.slice(events.indexOf("CALL agy") + 1, events.indexOf("CALL opencode")).join("\n")).toMatch(/agy.*2.*(minute|min)/i);
    expect(events.slice(events.indexOf("CALL agy") + 1, events.indexOf("CALL opencode")).join("\n")).toMatch(/solomon.*opencode/i);
    expect(events.join("\n")).not.toMatch(/quota|rate limit/i);
  });

  it("fails naming the timed-out arbiter and duration without recording a ruling", async () => {
    await expect(ask("review", config({ max_agent_silence_minutes: 2, max_iteration_minutes: 7 }), () => ({ reviewTask: async () => ({ ok: false, timedOut: true, error: "Timed out after 2 minutes without output" }) }))).rejects.toThrow(/agy[\s\S]*2[\s\S]*(minute|min)/i);
    const verdict = await checkVerdict(dir, diff);
    expect(verdict.ok).toBe(false);
    expect(verdict.verdict.arbitration).toBeUndefined();
  });
});
