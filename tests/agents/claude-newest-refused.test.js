import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
import { baseAgentConfig } from "../_fixtures/agents.js";
import { createNoopLogger } from "../_fixtures/loggers.js";
import { ClaudeAgent } from "../../src/agents/claude-agent.js";
import { AgyAgent } from "../../src/agents/agy-agent.js";
import { deadModelRecord, recordDeadModel, DEAD_MODEL_TTL_MS } from "../../src/agents/dead-models.js";
import { isModelUnavailableText } from "../../src/agents/model-errors.js";
import { routedCoderConfig } from "../../src/hu/coder-routing.js";
import { addAccount, assignAccounts } from "../../src/accounts/store.js";
import { projectKey } from "../../src/accounts/project-key.js";
import { applyModelProfile } from "../../src/utils/model-selector.js";
import { claudeAlias } from "../../src/models/claude-newest.js";
import { readOnlyRoleRunner } from "../../src/brain/read-only-role.js";
import { buildRoleFallbackChain } from "../../src/brain/role-fallback-chain.js";
import { runAuditWithFallback } from "../../src/audit/audit-fallback.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { withBrainRecovery } from "../../src/brain/with-brain-recovery.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/agents/resolve-bin.js", () => ({ resolveBin: vi.fn((name) => name) }));

const refusal = (model) => `There's an issue with the selected model (${model}). It may not exist or you may not have access to it. Run --model to pick a different model.`;
const response = (text, exitCode = 1, stream = false) => ({
  exitCode, stdout: "", stderr: [stream && JSON.stringify({ type: "system", subtype: "init" }), JSON.stringify({ type: "result", is_error: exitCode !== 0, result: text })].filter(Boolean).join("\n")
});
const modelOf = (call) => call[1][call[1].indexOf("--model") + 1];
const base = () => ({ ...baseAgentConfig(), coder: "claude", security: { env_allowlist: false } });
let home, previousHome, runCommand, logger;

beforeEach(async () => {
  previousHome = process.env.KARAJAN_HOME;
  home = mkdtempSync(join(tmpdir(), "kj-hu6329-"));
  process.env.KARAJAN_HOME = home;
  ({ runCommand } = await import("../../src/utils/process.js"));
  runCommand.mockReset();
  logger = createNoopLogger();
});
afterEach(() => {
  if (previousHome === undefined) delete process.env.KARAJAN_HOME;
  else process.env.KARAJAN_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

const agent = (config = base()) => new ClaudeAgent("claude", config, logger);
const lines = () => [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].map((c) => String(c[0]));

describe("HU-6329: Claude's newest model is refused", () => {
  it.each(["gemini", "codex"])("marks the family that answers an agy retry with coder %s, including remembered refusal", async (coder) => {
    runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "" });
    const model = "claude-sonnet-5-5";
    const config = { panel: { single_agent: true }, roles: { coder: { provider: coder === "gemini" ? "agy" : "codex", model: coder === "gemini" ? "gemini-2.5-pro" : "gpt-5.4" }, reviewer: { provider: "agy", model } } };
    const verdict = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_REVIEW_HU6329", confidence: 0.9 });
    const calls = [];
    const run = () => runOneShotReview({ diff: "diff --git a/x.js b/x.js\n+const MARKER_REVIEW = 1;\n", config, logger, projectDir: home, hostAgent: "codex", persist: false,
      detectAgents: async () => [{ name: "agy", available: true }, { name: "codex", available: true }],
      createAgentFn: (who, cfg) => { const resolved = new AgyAgent(who, cfg, logger).getRoleModel("reviewer"); calls.push(resolved); return { reviewTask: async () => resolved === model ? { ok: false, error: `The '${model}' model is not supported when using Codex with a ChatGPT account.` } : { ok: true, output: verdict } }; } });
    const first = await run();
    const second = await run();
    expect(calls).toEqual([model, null, null]);
    for (const result of [first, second]) {
      expect(result).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_REVIEW_HU6329" });
      expect(result).not.toHaveProperty("family_unknown");
      if (coder === "gemini") expect(result.same_ai).toMatch(/agy.*coder/i);
      else expect(result).not.toHaveProperty("same_ai");
    }
  });

  it.each([[1, false], [2, false], [1, true], [2, true]])("retries a refused older reviewer pin with %i account(s), batches=%s", async (count, batched) => {
    const dirs = ["a", "b"].slice(0, count).map((id) => { const dir = join(home, id); mkdirSync(dir); addAccount({ id, provider: "claude", dir }, { home }); return dir; });
    assignAccounts(projectKey(), "claude", ["a"], { home });
    const model = "claude-opus-5-5";
    const config = { ...base(), roles: { coder: { provider: "codex" }, reviewer: { provider: "claude", model } } };
    const verdict = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_REVIEW_HU6329", confidence: 0.9 });
    runCommand.mockImplementation(async (bin, args) => bin === "git" ? { exitCode: 1, stdout: "", stderr: "" } : args[args.indexOf("--model") + 1] === model ? response(refusal(model)) : response(verdict, 0));
    const part = (name) => `diff --git a/${name} b/${name}\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+${"x".repeat(Math.floor(DIFF_CLIP_CHARS * 0.6))}\n`;
    const result = await runOneShotReview({ diff: batched ? part("a.js") + part("b.js") : "diff --git a/x.js b/x.js\n+const MARKER_REVIEW = 1;\n", config, logger, projectDir: home, hostAgent: "codex", persist: false, createAgentFn: (_provider, cfg) => agent(cfg) });
    const calls = runCommand.mock.calls.filter(([bin]) => bin === "claude");
    expect(calls.map(modelOf)).toEqual(batched && count === 2 ? [model, CLAUDE_NEWEST.opus, model, CLAUDE_NEWEST.opus] : batched ? [model, CLAUDE_NEWEST.opus, CLAUDE_NEWEST.opus] : [model, CLAUDE_NEWEST.opus]);
    expect(calls.map((call) => call[2].env.CLAUDE_CONFIG_DIR)).toEqual(calls.map(() => dirs[0]));
    expect(result).toMatchObject({ verdict: "approved", summary: expect.stringContaining("MARKER_REVIEW_HU6329") });
    expect(result.model).toBe(CLAUDE_NEWEST.opus);
    if (batched) expect(result.batchReviewers).toEqual([{ reviewer: "claude", model: CLAUDE_NEWEST.opus }]);
  });

  it.each([false, true])("records the model answering a newest reviewer refusal (batches=%s)", async (batched) => {
    const config = { ...base(), roles: { coder: { provider: "codex" }, reviewer: { provider: "claude", model: CLAUDE_NEWEST.opus } } };
    const verdict = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_REVIEW_HU6329", confidence: 0.9 });
    const answered = "claude-opus-5-5";
    const answer = { exitCode: 0, stdout: "", stderr: JSON.stringify({ type: "result", is_error: false, result: verdict, modelUsage: { [answered]: {} } }) };
    runCommand.mockImplementation(async (bin) => bin === "git" ? { exitCode: 1, stdout: "", stderr: "" } : runCommand.mock.calls.filter(([name]) => name === "claude").length === 1 ? response(refusal(CLAUDE_NEWEST.opus)) : answer);
    const part = (name) => `diff --git a/${name} b/${name}\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+${"x".repeat(Math.floor(DIFF_CLIP_CHARS * 0.6))}\n`;
    const result = await runOneShotReview({ diff: batched ? part("a.js") + part("b.js") : "diff --git a/x.js b/x.js\n+const MARKER_REVIEW = 1;\n", config, logger, projectDir: home, hostAgent: "codex", persist: false, createAgentFn: (_provider, cfg) => agent(cfg) });
    expect(result.model).toBe(answered);
    expect(result).not.toHaveProperty("same_ai");
    expect(result).not.toHaveProperty("family_unknown");
    expect(runCommand.mock.calls.filter(([bin]) => bin === "claude").map(modelOf)).toEqual(batched ? [CLAUDE_NEWEST.opus, "opus", "opus"] : [CLAUDE_NEWEST.opus, "opus"]);
    if (batched) expect(result.batchReviewers).toEqual([{ reviewer: "claude", model: answered }]);
  });

  it.each([false, true])("records the model that ran as the declared tester (refused=%s)", async (refused) => {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: home });
    git("init", "-q"); writeFileSync(join(home, ".gitignore"), ".karajan/\ndead-models.json\n"); git("add", ".gitignore"); git("commit", "-qm", "initial");
    const config = { ...base(), projectDir: home, roles: { coder: { provider: "codex" }, tester: { provider: "claude", model: CLAUDE_NEWEST.opus } } };
    const answered = refused ? "claude-opus-5-5" : CLAUDE_NEWEST.opus;
    const answer = { exitCode: 0, stdout: "", stderr: JSON.stringify({ type: "result", is_error: false, result: "MARKER_TESTER_HU6329", modelUsage: { [answered]: {} } }) };
    if (refused) runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus)));
    runCommand.mockResolvedValue(answer);
    const deps = { resolveCardContext: async () => ({ huId: "HU-6329", title: "test", acceptanceTests: [{ type: "gherkin", content: "Then works" }] }), assertAgentsAvailable: async () => {}, takeCard: async () => {}, resolveRagContext: async () => null, pinnedCommands: async () => ({}), runTestFiles: vi.fn(), createAgent: (_provider, cfg) => ({ runTask: async (task) => { mkdirSync(join(home, "tests")); writeFileSync(join(home, "tests", "sample.test.js"), "import { it } from 'vitest';\n"); return agent(cfg).runTask(task); } }) };
    const result = await testAuthorCommand({ config, logger, flags: { card: "HU-6329", brief: true }, deps });
    expect(result.ok).toBe(true);
    const saved = JSON.parse(readFileSync(join(home, ".karajan/harness/test-contract/HU-6329.json"), "utf8"));
    expect(result.tester.model).toBe(answered);
    expect(saved.tester.model).toBe(answered);
    expect(runCommand.mock.calls.filter(([bin]) => bin === "claude").map(modelOf)).toEqual(refused ? [CLAUDE_NEWEST.opus, "opus"] : [CLAUDE_NEWEST.opus]);
  });

  it.each([["claude-sonnet-5-5", "claude-sonnet-5-5"], [null, "sonnet"]])("reports the answering model %s after a refusal and on the next run", async (reported, expected) => {
    const { config } = routedCoderConfig({ config: base(), card: { tier: "standard" } });
    const answer = { exitCode: 0, stdout: "", stderr: JSON.stringify({ type: "result", is_error: false, result: "MARKER_BRAIN_HU6329", ...(reported ? { modelUsage: { [reported]: {} } } : {}) }) };
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.sonnet))).mockResolvedValue(answer);
    const run = () => withBrainRecovery({ agent: agent(config), taskArgs: { role: "coder", prompt: "MARKER_PROMPT_HU6329" }, role: "coder" });
    const first = await run();
    const second = await run();
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.sonnet, "sonnet", "sonnet"]);
    expect([first.ranModel, second.ranModel]).toEqual([expected, expected]);
  });

  it("reports the newest sonnet when it answers without a refusal", async () => {
    const { config } = routedCoderConfig({ config: base(), card: { tier: "standard" } });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "", stderr: JSON.stringify({ type: "result", is_error: false, result: "MARKER_BRAIN_HU6329", modelUsage: { [CLAUDE_NEWEST.sonnet]: {} } }) });
    const result = await withBrainRecovery({ agent: agent(config), taskArgs: { role: "coder", prompt: "MARKER_PROMPT_HU6329" }, role: "coder" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.sonnet]);
    expect(result.ranModel).toBe(CLAUDE_NEWEST.sonnet);
  });

  it("keeps a declared model when only one account refused it, regardless of cwd", async () => {
    const dirs = ["a", "b"].map((id) => { const dir = join(home, id); mkdirSync(dir); addAccount({ id, provider: "claude", dir }, { home }); return dir; });
    const model = "claude-sonnet-4-5";
    const config = { ...base(), roles: { coder: { model } } };
    recordDeadModel({ provider: "claude", model, env: { CLAUDE_CONFIG_DIR: dirs[0] } });
    const cwd = vi.spyOn(process, "cwd");
    try {
      for (const dir of [home, dirs[0], dirs[1]]) {
        cwd.mockReturnValue(dir);
        expect(agent(config).getRoleModel("coder")).toBe(model);
      }
    } finally { cwd.mockRestore(); }
    assignAccounts(projectKey(), "claude", ["b"], { home });
    runCommand.mockResolvedValue(response("MARKER_SECOND_ACCOUNT_HU6329", 0));
    await agent(config).runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([model]);
    expect(runCommand.mock.calls[0][2].env.CLAUDE_CONFIG_DIR).toBe(dirs[1]);
  });

  it.each([false, true])("drops a declared model only when both refusals are live (expired=%s)", (expired) => {
    const dirs = ["a", "b"].map((id) => { const dir = join(home, id); mkdirSync(dir); addAccount({ id, provider: "claude", dir }, { home }); return dir; });
    const model = "claude-sonnet-4-5";
    for (const [index, dir] of dirs.entries()) recordDeadModel({ provider: "claude", model, env: { CLAUDE_CONFIG_DIR: dir }, now: expired && index === 1 ? Date.now() - DEAD_MODEL_TTL_MS - 1 : Date.now() });
    const configured = agent({ ...base(), roles: { coder: { model } } });
    expect(configured.getRoleModel("coder")).toBe(expired ? model : CLAUDE_NEWEST.opus);
    expect(logger.warn.mock.calls.some(([line]) => line.includes(model) && line.includes("roles.coder.model"))).toBe(!expired);
  });

  it("keeps a declared newest sonnet and uses its alias on the account that refused it", async () => {
    const dirs = ["a", "b"].map((id) => { const dir = join(home, id); mkdirSync(dir); addAccount({ id, provider: "claude", dir }, { home }); return dir; });
    assignAccounts(projectKey(), "claude", ["a"], { home });
    recordDeadModel({ provider: "claude", model: CLAUDE_NEWEST.sonnet, env: { CLAUDE_CONFIG_DIR: dirs[0] } });
    const config = { ...base(), roles: { coder: { model: CLAUDE_NEWEST.sonnet } } };
    const routed = agent(config);
    expect(routed.getRoleModel("coder")).toBe(CLAUDE_NEWEST.sonnet);
    runCommand.mockResolvedValue(response("MARKER_ROUTED_ACCOUNT_HU6329", 0));
    await routed.runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual(["sonnet"]);
    expect(runCommand.mock.calls[0][2].env.CLAUDE_CONFIG_DIR).toBe(dirs[0]);
  });

  it("remembers a refusal per account and leaves the other account free to try the full model", async () => {
    const dirs = ["a", "b"].map((id) => { const dir = join(home, id); mkdirSync(dir); addAccount({ id, provider: "claude", dir }, { home }); return dir; });
    const select = (id) => assignAccounts(projectKey(process.cwd()), "claude", [id], { home });
    select("a");
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValue(response("MARKER_ACCOUNT_HU6329", 0));
    await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    select("b");
    await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    select("a");
    await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus", CLAUDE_NEWEST.opus, "opus"]);
    expect(runCommand.mock.calls.map((call) => call[2].env.CLAUDE_CONFIG_DIR)).toEqual([dirs[0], dirs[0], dirs[1], dirs[0]]);
    expect(lines().filter((line) => line.includes(CLAUDE_NEWEST.opus) && line.includes("opus"))).toHaveLength(1);
  });

  it("keeps the existing unscoped store key with one account", async () => {
    const dir = join(home, "a"); mkdirSync(dir);
    addAccount({ id: "a", provider: "claude", dir }, { home });
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValueOnce(response("MARKER_ACCOUNT_HU6329", 0));
    await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(Object.keys(JSON.parse(readFileSync(join(home, "dead-models.json"), "utf8")))).toEqual([`claude::${CLAUDE_NEWEST.opus}`]);
  });

  const sources = [
    ["tier", () => routedCoderConfig({ config: base(), card: { tier: "standard" } }).config, CLAUDE_NEWEST.sonnet, "sonnet", "coder"],
    ["profile", () => { const config = base(); applyModelProfile(config, "deep"); return config; }, CLAUDE_NEWEST.opus, "opus", "coder"],
    ["start role", () => ({ ...base(), roles: { start: { model: CLAUDE_NEWEST.opus } } }), CLAUDE_NEWEST.opus, "opus", "start"],
    ["by_provider", () => routedCoderConfig({ config: { ...base(), model_routing: { by_provider: { claude: { medium: CLAUDE_NEWEST.sonnet } } } }, card: { tier: "standard" } }).config, CLAUDE_NEWEST.sonnet, "sonnet", "coder"],
    ["card coder_model", () => routedCoderConfig({ config: base(), card: { tier: "standard", coderModel: CLAUDE_NEWEST.opus } }).config, CLAUDE_NEWEST.opus, "opus", "coder"],
    ["role model", () => ({ ...base(), roles: { coder: { model: CLAUDE_NEWEST.opus } } }), CLAUDE_NEWEST.opus, "opus", "coder"],
    ["coder options", () => ({ ...base(), coder_options: { model: CLAUDE_NEWEST.opus } }), CLAUDE_NEWEST.opus, "opus", "coder"]
  ];
  it.each(sources.flatMap((row) => ["runTask", "reviewTask"].map((method) => [...row, method])))(
    "%s uses the family alias (case %#)", async (_source, config, model, alias, role, method) => {
      runCommand.mockResolvedValueOnce(response(refusal(model))).mockResolvedValueOnce(response("MARKER_SOURCE_HU6329", 0));
      const result = await agent(config())[method]({ role, prompt: "MARKER_PROMPT_HU6329" });
      expect(runCommand.mock.calls.map(modelOf)).toEqual([model, alias]);
      expect(result.output).toContain("MARKER_SOURCE_HU6329");
    }
  );

  it.each(["card-writer", "commiter"])("retries the profile-selected model for read-only role %s", async (role) => {
    const config = { ...base(), roles: { coder: { provider: "claude" }, [role]: { provider: "claude" } } };
    applyModelProfile(config, "deep");
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValueOnce(response("MARKER_READONLY_HU6329", 0));
    const result = await readOnlyRoleRunner(config, role)({ prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus"]);
    expect(result.output).toContain("MARKER_READONLY_HU6329");
  });

  it.each([...Object.entries(CLAUDE_NEWEST).map(([family, model]) => [model, family]), ["opus", null], ["claude-opus-4-6", null], [null, null]])(
    "maps newest model %s to family %s only", (model, family) => {
      expect(claudeAlias(model)).toBe(family);
    }
  );

  it("does not append the same default after a declared default model", () => {
    const config = { ...base(), roles: { coder: { provider: "claude", model: CLAUDE_NEWEST.opus, fallback: { provider: "codex" } } } };
    const chain = buildRoleFallbackChain({ config, role: "coder", createAgentFn: () => ({ runTask: vi.fn() }) });
    expect(chain.provider).toBe("codex");
    expect(chain.fallback).toBeNull();
  });
  it.each([["runTask", "coder", false], ["runTask", "coder", true], ["reviewTask", "reviewer", true]])(
    "%s retries the default once in %s stream=%s, preserving the call", async (method, role, stream) => {
      runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus), 1, stream))
        .mockResolvedValueOnce(response("MARKER_SUCCESS_HU6329", 0, stream));
      const task = { role, prompt: "MARKER_PROMPT_HU6329", env: { MARKER_ENV_HU6329: "MARKER_VALUE_HU6329" }, ...(stream ? { onOutput: vi.fn() } : {}) };
      const result = await agent()[method](task);
      expect(runCommand).toHaveBeenCalledTimes(2);
      const [first, second] = runCommand.mock.calls;
      expect([modelOf(first), modelOf(second)]).toEqual([CLAUDE_NEWEST.opus, "opus"]);
      expect(second[0]).toBe(first[0]);
      expect(second[1].map((x, i) => i === second[1].indexOf("--model") + 1 ? CLAUDE_NEWEST.opus : x)).toEqual(first[1]);
      expect(second[2].input).toBe(first[2].input);
      expect(second[2].env).toEqual(first[2].env);
      expect(result.ok).toBe(true);
      expect(result.output).toContain("MARKER_SUCCESS_HU6329");
      expect(lines().filter((line) => line.includes(CLAUDE_NEWEST.opus) && line.includes("opus"))).toHaveLength(1);
      expect(deadModelRecord("claude", CLAUDE_NEWEST.opus)).not.toBeNull();
    }
  );

  it.each([["standard", 1, "sonnet"], ["trivial", 1, "haiku"], ["standard", 2, "opus"]])(
    "routes %s attempt %i and retries with %s", async (tier, attempt, alias) => {
      const { config } = routedCoderConfig({ config: base(), card: { tier }, attempt });
      runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST[alias])))
        .mockResolvedValueOnce(response("MARKER_ROUTED_HU6329", 0));
      const result = await agent(config).runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
      expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST[alias], alias]);
      expect(result.output).toContain("MARKER_ROUTED_HU6329");
      expect(deadModelRecord("claude", CLAUDE_NEWEST[alias])).not.toBeNull();
      const [first, second] = runCommand.mock.calls;
      expect(second[1].map((x, i) => i === second[1].indexOf("--model") + 1 ? CLAUDE_NEWEST[alias] : x)).toEqual(first[1]);
    }
  );

  it("retries a default start role", async () => {
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValueOnce(response("MARKER_START_HU6329", 0));
    const result = await agent().runTask({ role: "start", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus"]);
    expect(result.output).toContain("MARKER_START_HU6329");
  });

  it.each([[false, "opus"], [true, CLAUDE_NEWEST.opus]])("uses the remembered model with expired=%s", async (expired, expected) => {
    recordDeadModel({ provider: "claude", model: CLAUDE_NEWEST.opus, now: expired ? Date.now() - DEAD_MODEL_TTL_MS - 1 : Date.now() });
    runCommand.mockResolvedValue(response("MARKER_REMEMBERED_HU6329", 0));
    await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([expected]);
    expect(lines().filter((line) => line.includes(CLAUDE_NEWEST.opus) && line.includes("opus"))).toHaveLength(0);
  });

  it.each(["claude-opus-5-5", "opus"])("does not substitute declared model %s", async (model) => {
    runCommand.mockResolvedValue(response(refusal(model)));
    const result = await agent({ ...base(), roles: { coder: { model } } }).runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([model]);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(refusal(model));
  });

  it.each([true, false])("audit with a declared newest model does not repeat it (alias succeeds=%s)", async (succeeds) => {
    const config = { ...base(), roles: { audit: { provider: "claude", model: CLAUDE_NEWEST.opus } } };
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValueOnce(response("MARKER_AUDIT_HU6329", succeeds ? 0 : 1));
    const result = await runAuditWithFallback({ config, logger, roleInput: {}, deterministicCtx: {}, available: ["claude"], createRole: (cfg) => ({
      executeWithDeterministic: () => agent(cfg).runTask({ role: "audit", prompt: "MARKER_PROMPT_HU6329" })
    }) });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus"]);
    expect(result.ok).toBe(succeeds);
    if (succeeds) expect(result.output).toContain("MARKER_AUDIT_HU6329");
  });

  it.each([true, false])("role chain with a declared newest model does not repeat it (alias succeeds=%s)", async (succeeds) => {
    const config = { ...base(), roles: { coder: { provider: "claude", model: CLAUDE_NEWEST.opus } } };
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValueOnce(response("MARKER_CHAIN_HU6329", succeeds ? 0 : 1));
    const result = await agent(config).runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    const chain = buildRoleFallbackChain({ config, role: "coder", createAgentFn: (_provider, cfg) => agent(cfg) });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus"]);
    expect(result.ok).toBe(succeeds);
    if (succeeds) expect(result.output).toContain("MARKER_CHAIN_HU6329");
    else expect(chain).toBeNull();
  });

  it("returns the alias failure without another retry", async () => {
    runCommand.mockResolvedValueOnce(response(refusal(CLAUDE_NEWEST.opus))).mockResolvedValue(response("MARKER_ALIAS_FAILURE_HU6329"));
    const result = await agent().runTask({ role: "coder", prompt: "MARKER_PROMPT_HU6329" });
    expect(runCommand.mock.calls.map(modelOf)).toEqual([CLAUDE_NEWEST.opus, "opus"]);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("MARKER_ALIAS_FAILURE_HU6329");
  });

  it.each([
    ["quota", "Rate limit exceeded. Please wait before retrying."],
    ["session", "Not logged in. Please log in."],
    ["crash", "MARKER_CRASH_HU6329"],
    ["quoted prompt", `MARKER_PROMPT_HU6329 ${refusal(CLAUDE_NEWEST.opus)}`]
  ])("does not retry %s", async (kind, message) => {
    const prompt = kind === "quoted prompt" ? message : "MARKER_PROMPT_HU6329";
    runCommand.mockResolvedValue(response(kind === "quoted prompt" ? "MARKER_OTHER_FAILURE_HU6329" : message));
    const result = await agent().runTask({ role: "coder", prompt });
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
  });

  it("recognizes the real Claude refusal", () => {
    expect(isModelUnavailableText(refusal(CLAUDE_NEWEST.opus))).toBe(true);
  });
});
