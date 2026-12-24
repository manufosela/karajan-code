// HU-5675: on Solomon quota, rate-limit or AccountsExhaustedError exhaustion, kj solomon switches to
// roles.solomon.fallback (provider + model, walking fallback.fallback up to MAX_CHAIN_LINKS), skips backups
// that are the brain (host) or any reviewer of the loop with a warning naming them, fails with arbiterFailure
// on non-quota errors or when no usable backup remains, and changes nothing without a configured backup.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectAvailableAgents: async () => ["claude", "codex", "agy", "opencode"].map((name) => ({ name, available: true })),
}));

import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { MAX_CHAIN_LINKS } from "../../src/brain/role-fallback-chain.js";
import { solomonCommand } from "../../src/commands/review-gate.js";
import { defaultCommandRunner } from "../../src/infrastructure/command-runner.js";
import { arbitrateTestDispute, runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { checkVerdict, diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { withKarajanHome } from "../../src/utils/paths.js";
import { createNoopLogger } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const DIFF = "diff --git a/x.js b/x.js\n+const ok = true;\n";
const DIFF_ROUND_1 = "diff --git a/x.js b/x.js\n+const round = 1;\n";
const QUOTA_ERROR = "ERROR: You've hit your usage limit. Upgrade to Pro or try again at Aug 8th, 2026 6:55 AM.";
const RATE_LIMIT_ERROR = "429 Too Many Requests: rate limit exceeded";
const ISSUE = { id: "C1", severity: "medium", category: "style", description: "naming could be clearer" };

const failingAgent = (error) => ({ reviewTask: vi.fn(async () => ({ ok: false, error })) });
const throwingAgent = (err) => ({ reviewTask: vi.fn(async () => { throw err; }) });
const rulingAgent = (ruling = "approve", reasoning = "MARKER_HU5675_OK", extra = {}) => ({
  reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling, reasoning, ...extra }) })),
});
const warned = (log) => log.warn.mock.calls.flat().map(String).join("\n");
const chainOf = (links) => links.reduceRight((fallback, entry) => (fallback ? { ...entry, fallback } : { ...entry }), undefined);
const modelArg = (args) => (args.includes("--model") ? args[args.indexOf("--model") + 1] ?? null : null);
const makeConfig = ({ provider = "agy", model = "gemini-3-pro", fallback } = {}) => ({
  roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider, model, ...(fallback ? { fallback } : {}) } },
});

let dir, logger;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-backup-"));
  logger = createNoopLogger();
  await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "codex", issues: [ISSUE] });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function makeHarness({ agents, available, hostAgent = "claude", config }) {
  const calls = [];
  const names = available ?? ["claude", "codex", ...Object.keys(agents)];
  const createAgentFn = vi.fn((provider, cfg) => {
    calls.push([provider, cfg?.roles?.solomon?.model ?? null]);
    const agent = agents[provider];
    if (!agent) throw new Error(`unexpected solomon requested: ${provider}`);
    return agent;
  });
  return {
    calls,
    run: () => runSolomonArbitration({
      diff: DIFF, position: "MARKER_HU5675_POSITION", config, logger, projectDir: dir, hostAgent, createAgentFn,
      detectAgents: async () => [...new Set(names)].map((name) => ({ name, available: true })),
    }),
  };
}

function prepareDisputedTest() {
  const target = "tests/feature.test.js";
  const body = "MARKER_TEST_CONTENT\n";
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, target), body);
  const contractDir = path.join(dir, ".karajan/harness/test-contract");
  fs.mkdirSync(contractDir, { recursive: true });
  fs.writeFileSync(path.join(contractDir, "HU-5945.json"), JSON.stringify({ card: "HU-5945", files: [{ path: target, sha256: createHash("sha256").update(body).digest("hex") }] }));
  return target;
}

describe("solomon configured fallback on quota exhaustion (HU-5675)", () => {
  it.each(["review", "test dispute"])("skips an uninstalled first backup for a %s", async (kind) => {
    const target = prepareDisputedTest();
    const calls = [];
    const config = makeConfig({ provider: "agy", fallback: chainOf([{ provider: "opencode" }, { provider: "codex" }]) });
    const args = {
      config, logger, projectDir: dir, hostAgent: "claude",
      detectAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
      createAgentFn: (provider) => ({ reviewTask: async () => { calls.push(provider); return { ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_RULING" }) }; } }),
    };
    const run = () => kind === "review"
      ? runSolomonArbitration({ ...args, diff: DIFF, position: "MARKER_POSITION" })
      : arbitrateTestDispute({ ...args, card: { huId: "HU-5945" }, dispute: { target, position: "MARKER_POSITION", by: "codex" } });
    const result = await run().catch((error) => error);
    expect(result).toMatchObject({ ruling: "reject", solomon: "codex", reasoning: "MARKER_RULING" });
    expect(calls).toEqual(["codex"]);
  });

  it.each(["review", "test dispute"])("refuses a %s when no declared arbiter or backup is installed", async (kind) => {
    const target = prepareDisputedTest();
    const calls = [];
    const config = makeConfig({ provider: "agy", fallback: chainOf([{ provider: "opencode" }, { provider: "kimi" }]) });
    const args = {
      config, logger, projectDir: dir, hostAgent: "claude",
      detectAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
      createAgentFn: (provider) => { calls.push(provider); return rulingAgent(); },
    };
    const run = () => kind === "review"
      ? runSolomonArbitration({ ...args, diff: DIFF, position: "MARKER_POSITION" })
      : arbitrateTestDispute({ ...args, card: { huId: "HU-5945" }, dispute: { target, position: "MARKER_POSITION", by: "codex" } });
    await expect(run()).rejects.toThrow(/third AI/i);
    expect(calls).toEqual([]);
  });

  it("asks each available backup once when the declared arbiter is unavailable for a review", async () => {
    const calls = [];
    const agents = Object.fromEntries(["claude", "codex"].map((provider) => [provider, {
      reviewTask: vi.fn(async () => { calls.push(provider); return provider === "claude" ? { ok: false, error: QUOTA_ERROR } : { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_REVIEW_RULING" }) }; }),
    }]));
    const fallback = chainOf([{ provider: "claude" }, { provider: "codex" }]);
    const harness = makeHarness({ agents, available: ["claude", "codex"], config: makeConfig({ fallback }) });
    await harness.run().catch(() => {});
    expect(calls).toEqual(["claude", "codex"]);
  });

  it("asks each available backup once when the declared arbiter is unavailable for a test dispute", async () => {
    const target = "tests/feature.test.js";
    const body = "MARKER_TEST_CONTENT\n";
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, target), body);
    const contractDir = path.join(dir, ".karajan/harness/test-contract");
    fs.mkdirSync(contractDir, { recursive: true });
    fs.writeFileSync(path.join(contractDir, "HU-5945.json"), JSON.stringify({ card: "HU-5945", files: [{ path: target, sha256: createHash("sha256").update(body).digest("hex") }] }));
    const calls = [];
    const fallback = chainOf([{ provider: "claude" }, { provider: "codex" }]);
    await arbitrateTestDispute({
      config: makeConfig({ fallback }), logger, projectDir: dir, card: { huId: "HU-5945" }, hostAgent: "claude",
      dispute: { target, position: "MARKER_POSITION", by: "codex" },
      detectAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
      createAgentFn: (provider) => ({ reviewTask: async () => { calls.push(provider); return provider === "claude" ? { ok: false, error: QUOTA_ERROR } : { ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_TEST_RULING" }) }; } }),
    }).catch(() => {});
    expect(calls).toEqual(["claude", "codex"]);
  });

  it("runs the configured reviewer first with its model and marks its ruling", async () => {
    const agents = { codex: rulingAgent(), claude: rulingAgent() };
    const config = makeConfig({ provider: "codex", model: "MARKER_CODEX_MODEL", fallback: { provider: "claude", model: "MARKER_CLAUDE_MODEL" } });
    const harness = makeHarness({ agents, available: ["claude", "codex"], config });
    const result = await harness.run().catch((error) => error);
    const stored = await loadVerdict(dir, diffHash(DIFF));
    expect(result).toMatchObject({ ruling: "approve", solomon: "codex", record: { arbitration: { same_ai: expect.stringMatching(/reviewer/i) } } });
    expect(harness.calls).toEqual([["codex", "MARKER_CODEX_MODEL"]]);
    expect(agents.claude.reviewTask).not.toHaveBeenCalled();
    expect(warned(logger)).toMatch(/reviewer/i);
    expect(warned(logger)).toMatch(/same AI/i);
    expect(stored?.arbitration?.same_ai).toMatch(/reviewer/i);
  });

  it("runs the host backup only after the configured reviewer exhausts its quota", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), claude: rulingAgent() };
    const config = makeConfig({ provider: "codex", model: "MARKER_CODEX_MODEL", fallback: { provider: "claude", model: "MARKER_CLAUDE_MODEL" } });
    const harness = makeHarness({ agents, available: ["claude", "codex"], config });
    const result = await harness.run().catch((error) => error);
    expect(harness.calls).toEqual([["codex", "MARKER_CODEX_MODEL"], ["claude", "MARKER_CLAUDE_MODEL"]]);
    expect(result).toMatchObject({ ruling: "approve", solomon: "claude", record: { arbitration: { same_ai: expect.stringMatching(/host/i) } } });
    expect(warned(logger)).toMatch(/host/i);
  });

  it("refuses the configured reviewer without a backup when no third agent exists", async () => {
    const agents = { codex: rulingAgent(), claude: rulingAgent() };
    const harness = makeHarness({ agents, available: ["claude", "codex"], config: makeConfig({ provider: "codex" }) });
    await expect(harness.run()).rejects.toThrow();
    expect(agents.codex.reviewTask).not.toHaveBeenCalled();
    expect(agents.claude.reviewTask).not.toHaveBeenCalled();
  });
  it("does not mark an independent arbiter when single-agent mode is left in the config", async () => {
    const agent = rulingAgent();
    const config = { ...makeConfig(), panel: { single_agent: true } };
    const harness = makeHarness({ agents: { agy: agent }, available: ["claude", "codex", "agy"], config });
    const result = await harness.run();
    const stored = await loadVerdict(dir, diffHash(DIFF));
    expect(result).toMatchObject({ ruling: "approve", solomon: "agy" });
    expect(agent.reviewTask).toHaveBeenCalledOnce();
    expect(result.record.arbitration).not.toHaveProperty("same_ai");
    expect(stored.arbitration).not.toHaveProperty("same_ai");
  });

  it("allows a sole Claude to arbitrate only in single-agent mode and records the bias", async () => {
    await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "claude", issues: [ISSUE] });
    const agent = rulingAgent();
    const config = { panel: { single_agent: true }, roles: { coder: { provider: "claude" }, reviewer: { provider: "claude" }, solomon: { provider: "claude" } } };
    const withoutMode = makeHarness({ agents: { claude: agent }, available: ["claude"], config: { roles: config.roles } });
    await expect(withoutMode.run()).rejects.toThrow();
    expect(agent.reviewTask).not.toHaveBeenCalled();
    const harness = makeHarness({ agents: { claude: agent }, available: ["claude"], config });
    const result = await harness.run().catch((error) => error);
    const stored = await loadVerdict(dir, diffHash(DIFF));
    expect(result).toMatchObject({ ruling: "approve", solomon: "claude" });
    expect(agent.reviewTask).toHaveBeenCalledOnce();
    expect(stored?.arbitration?.same_ai).toMatch(/claude|same AI/i);
  });

  it("has the backup arbitrate when agy's AI credits are too low (HU-6023)", async () => {
    const agents = { agy: failingAgent("Your AI credits balance is too low to continue"), opencode: rulingAgent("reject", "MARKER_HU6023_RULING") };
    const harness = makeHarness({ agents, config: makeConfig({ fallback: { provider: "opencode" } }) });
    const result = await harness.run().catch((error) => error);
    expect(result).toMatchObject({ ruling: "reject", solomon: "opencode", reasoning: "MARKER_HU6023_RULING" });
    expect(harness.calls.map(([provider]) => provider)).toEqual(["agy", "opencode"]);
    expect(agents.opencode.reviewTask).toHaveBeenCalledOnce();
  });
  it("switches to roles.solomon.fallback (provider and model) on quota exhaustion and names it in the ruling", async () => {
    const agents = { agy: failingAgent(QUOTA_ERROR), opencode: rulingAgent("approve", "MARKER_HU5675_QUOTA_BACKUP") };
    const harness = makeHarness({ agents, config: makeConfig({ fallback: { provider: "opencode", model: "o-fast" } }) });

    const res = await harness.run();
    const check = await checkVerdict(dir, DIFF);

    expect(res).toMatchObject({ ruling: "approve", solomon: "opencode", reasoning: "MARKER_HU5675_QUOTA_BACKUP" });
    expect(check.ok).toBe(true);
    expect(check.verdict.reviewer).toBe("solomon:opencode");
    expect(check.verdict.arbitration.solomon).toBe("opencode");
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", "o-fast"]]);
  });

  it("switches on rate-limit exhaustion, drops the primary model when the backup pins none, and names the backup on reject rulings", async () => {
    const agents = { agy: failingAgent(RATE_LIMIT_ERROR), opencode: rulingAgent("reject", "MARKER_HU5675_RATE_LIMIT") };
    const harness = makeHarness({ agents, config: makeConfig({ fallback: { provider: "opencode" } }) });

    const res = await harness.run();
    const stored = await loadVerdict(dir, diffHash(DIFF));

    expect(res).toMatchObject({ ruling: "reject", solomon: "opencode", reasoning: "MARKER_HU5675_RATE_LIMIT" });
    expect(stored?.verdict).toBe("rejected");
    expect(stored?.arbitration?.solomon).toBe("opencode");
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", null]]);
  });

  it("switches to the configured backup on AccountsExhaustedError while letting unrelated errors propagate", async () => {
    const config = makeConfig({ fallback: { provider: "opencode", model: "o-fast" } });
    const unusedBackup = rulingAgent("approve");
    const crashHarness = makeHarness({ agents: { agy: throwingAgent(new Error("MARKER_HU5675_CRASH")), opencode: unusedBackup }, config });
    await expect(crashHarness.run()).rejects.toThrow("MARKER_HU5675_CRASH");
    expect(unusedBackup.reviewTask).not.toHaveBeenCalled();

    const exhaustedErr = new AccountsExhaustedError("accounts: every agy account is out of its limit: a until 2026-12-14T17:00:00.000Z");
    const accountsHarness = makeHarness({ agents: { agy: throwingAgent(exhaustedErr), opencode: rulingAgent("approve", "MARKER_HU5675_ACCOUNTS_BACKUP") }, config });
    const res = await accountsHarness.run();
    const check = await checkVerdict(dir, DIFF);

    expect(res).toMatchObject({ ruling: "approve", solomon: "opencode", reasoning: "MARKER_HU5675_ACCOUNTS_BACKUP" });
    expect(check.verdict?.reviewer).toBe("solomon:opencode");
    expect(accountsHarness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", "o-fast"]]);
  });

  it("walks fallback.fallback in order across quota, rate-limit and AccountsExhaustedError with each link's provider and model", async () => {
    const exhaustedErr = new AccountsExhaustedError("accounts: every kimi account is out of its limit: k1 until 2026-12-14T18:00:00.000Z");
    const agents = {
      agy: failingAgent(QUOTA_ERROR),
      opencode: failingAgent(RATE_LIMIT_ERROR),
      kimi: throwingAgent(exhaustedErr),
      copilot: rulingAgent("approve", "MARKER_HU5675_CHAIN_OK"),
    };
    const fallback = chainOf([
      { provider: "opencode", model: "o-fast" },
      { provider: "kimi", model: "k2" },
      { provider: "copilot", model: "gpt-5.4" },
    ]);
    const harness = makeHarness({ agents, config: makeConfig({ fallback }) });

    const res = await harness.run();
    const check = await checkVerdict(dir, DIFF);

    expect(res).toMatchObject({ ruling: "approve", solomon: "copilot", reasoning: "MARKER_HU5675_CHAIN_OK" });
    expect(check.verdict?.reviewer).toBe("solomon:copilot");
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", "o-fast"], ["kimi", "k2"], ["copilot", "gpt-5.4"]]);
  });

  it("walks at most MAX_CHAIN_LINKS configured links, ignores links past the cap, and fails with arbiterFailure", async () => {
    const links = Array.from({ length: MAX_CHAIN_LINKS + 1 }, (_, i) => ({ provider: `backup${i + 1}`, model: `model-${i + 1}` }));
    const agents = {
      agy: failingAgent(QUOTA_ERROR),
      ...Object.fromEntries(links.slice(0, MAX_CHAIN_LINKS).map((l) => [l.provider, failingAgent(QUOTA_ERROR)])),
      [links[MAX_CHAIN_LINKS].provider]: rulingAgent("approve", "MARKER_HU5675_OVER_CAP"),
    };
    const harness = makeHarness({ agents, config: makeConfig({ fallback: chainOf(links) }) });

    await expect(harness.run()).rejects.toThrow(/solomon .* failed:[\s\S]*(?:roles\.solomon\.provider|install a third agent CLI)/);
    expect(agents[links[MAX_CHAIN_LINKS].provider].reviewTask).not.toHaveBeenCalled();
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ...links.slice(0, MAX_CHAIN_LINKS).map((l) => [l.provider, l.model])]);
  });

  it("runs a host backup and marks its ruling", async () => {
    const agents = { agy: failingAgent(QUOTA_ERROR), claude: rulingAgent("approve"), opencode: failingAgent(QUOTA_ERROR) };
    const harness = makeHarness({
      agents,
      hostAgent: "claude",
      config: makeConfig({ fallback: chainOf([{ provider: "claude", model: "opus" }, { provider: "opencode", model: "o-fast" }]) }),
    });

    const res = await harness.run();
    const warnings = warned(logger);

    expect(res).toMatchObject({ ruling: "approve", solomon: "claude", record: { arbitration: { same_ai: expect.stringMatching(/host/i) } } });
    expect(agents.claude.reviewTask).toHaveBeenCalledOnce();
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", "o-fast"], ["claude", "opus"]]);
    expect(warnings).toContain("claude");
    expect(warnings).toMatch(/brain|host/i);
    expect(warnings).toMatch(/same AI/i);
  });

  it("runs reviewer backups and marks the ruling", async () => {
    const branch = "feat/hu-5675-solomon-backup";
    const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv() });
    git("init", "-q", "-b", branch);
    git("commit", "--allow-empty", "-qm", "base");
    fs.rmSync(path.join(dir, ".karajan", "reviews"), { recursive: true, force: true });
    await saveVerdict(dir, DIFF_ROUND_1, { verdict: "rejected", reviewer: "gemini", branch, issues: [ISSUE] });
    await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "codex", branch, issues: [ISSUE] });

    const agents = {
      agy: failingAgent(QUOTA_ERROR),
      codex: failingAgent(QUOTA_ERROR),
      gemini: rulingAgent("approve"),
      opencode: failingAgent(QUOTA_ERROR),
    };
    const fallback = chainOf([
      { provider: "codex", model: "gpt-5.4" },
      { provider: "gemini", model: "gemini-2.5-pro" },
      { provider: "opencode", model: "o-fast" },
    ]);
    const harness = makeHarness({ agents, hostAgent: "claude", config: makeConfig({ fallback }) });

    const res = await harness.run();
    const warnings = warned(logger);

    expect(res).toMatchObject({ ruling: "approve", solomon: "gemini", record: { arbitration: { same_ai: expect.stringMatching(/reviewer/i) } } });
    expect(agents.codex.reviewTask).toHaveBeenCalledOnce();
    expect(agents.gemini.reviewTask).toHaveBeenCalledOnce();
    expect(harness.calls).toEqual([["agy", "gemini-3-pro"], ["opencode", "o-fast"], ["codex", "gpt-5.4"], ["gemini", "gemini-2.5-pro"]]);
    expect(warnings).toContain("codex");
    expect(warnings).toContain("gemini");
    expect(warnings).toMatch(/reviewer/i);
    expect(warnings).toMatch(/same AI/i);
  });

  it("does not switch on non-quota failures from the primary or a configured backup and fails with arbiterFailure", async () => {
    const primaryAuth = { agy: failingAgent("401 Unauthorized: session expired"), opencode: rulingAgent("approve") };
    const primaryHarness = makeHarness({
      agents: primaryAuth,
      available: ["claude", "codex", "agy", "opencode"],
      config: makeConfig({ fallback: { provider: "opencode", model: "o-fast" } }),
    });
    await expect(primaryHarness.run()).rejects.toThrow(/solomon agy failed: 401 Unauthorized[\s\S]*roles\.solomon\.provider[\s\S]*opencode/);
    expect(primaryAuth.opencode.reviewTask).not.toHaveBeenCalled();

    const backupFail = {
      agy: failingAgent(QUOTA_ERROR),
      opencode: failingAgent("MARKER_HU5675_BACKUP_BOOM"),
      copilot: rulingAgent("approve"),
    };
    const backupHarness = makeHarness({
      agents: backupFail,
      available: ["claude", "codex", "agy", "opencode", "copilot"],
      config: makeConfig({ fallback: chainOf([{ provider: "opencode", model: "o-fast" }, { provider: "copilot" }]) }),
    });
    await expect(backupHarness.run()).rejects.toThrow(/solomon opencode failed: MARKER_HU5675_BACKUP_BOOM[\s\S]*roles\.solomon\.provider[\s\S]*copilot/);
    expect(backupFail.copilot.reviewTask).not.toHaveBeenCalled();
  });

  it("fails with arbiterFailure and its hint when every configured backup is out of quota", async () => {
    const allSkipped = { agy: failingAgent(QUOTA_ERROR), claude: failingAgent(QUOTA_ERROR), codex: failingAgent(QUOTA_ERROR) };
    const skippedHarness = makeHarness({
      agents: allSkipped,
      available: ["claude", "codex", "agy"],
      hostAgent: "claude",
      config: makeConfig({ fallback: chainOf([{ provider: "claude" }, { provider: "codex" }]) }),
    });
    await expect(skippedHarness.run()).rejects.toThrow(/solomon codex failed:.*usage limit[\s\S]*roles\.solomon\.provider/i);
    expect(allSkipped.claude.reviewTask).toHaveBeenCalledOnce();
    expect(allSkipped.codex.reviewTask).toHaveBeenCalledOnce();
    expect(warned(logger)).toContain("claude");
    expect(warned(logger)).toContain("codex");

    const allExhausted = { agy: failingAgent(QUOTA_ERROR), opencode: failingAgent(RATE_LIMIT_ERROR), copilot: rulingAgent("approve") };
    const exhaustedHarness = makeHarness({
      agents: allExhausted,
      available: ["claude", "codex", "agy", "opencode", "copilot"],
      config: makeConfig({ fallback: { provider: "opencode", model: "o-fast" } }),
    });
    await expect(exhaustedHarness.run()).rejects.toThrow(/solomon (?:agy|opencode) failed:[\s\S]*roles\.solomon\.provider[\s\S]*copilot/);
    expect(allExhausted.copilot.reviewTask).not.toHaveBeenCalled();
  });

  it("changes nothing without roles.solomon.fallback configured", async () => {
    const quotaAgents = { agy: failingAgent(QUOTA_ERROR), opencode: rulingAgent("approve") };
    const quotaHarness = makeHarness({ agents: quotaAgents, available: ["claude", "codex", "agy", "opencode"], config: makeConfig() });
    await expect(quotaHarness.run()).rejects.toThrow(/solomon agy failed:.*usage limit[\s\S]*roles\.solomon\.provider[\s\S]*opencode/i);
    expect(quotaAgents.opencode.reviewTask).not.toHaveBeenCalled();
    expect(quotaHarness.calls).toEqual([["agy", "gemini-3-pro"]]);

    const exhaustedErr = new AccountsExhaustedError("accounts: every agy account is out of its limit: a until 2026-12-14T19:00:00.000Z");
    const accountsAgents = { agy: throwingAgent(exhaustedErr), opencode: rulingAgent("approve") };
    const accountsHarness = makeHarness({ agents: accountsAgents, available: ["claude", "codex", "agy", "opencode"], config: makeConfig() });
    await expect(accountsHarness.run()).rejects.toBe(exhaustedErr);
    expect(accountsAgents.opencode.reviewTask).not.toHaveBeenCalled();
    expect(accountsHarness.calls).toEqual([["agy", "gemini-3-pro"]]);
  });
});

describe("kj solomon with roles.solomon.fallback (HU-5675)", () => {
  const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "GEMINI_CLI", "OPENCODE"];
  let repo, home, cwd0, exit0, env0, runnerSpy, logSpy, stagedDiff;

  beforeEach(async () => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-solomon-cli-backup-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-solomon-cli-home-"));
    [cwd0, exit0, env0] = [process.cwd(), process.exitCode, Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))];
    process.env.CLAUDECODE = "1";
    for (const k of ENV_KEYS.slice(1)) delete process.env[k];
    process.exitCode = 0;

    const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "README.md"), "base\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/HU-5675-solomon-backup");
    fs.writeFileSync(path.join(repo, "README.md"), "updated for MARKER_HU5675_CLI\n");
    git("add", "README.md");
    stagedDiff = git("diff", "--cached");
    await saveVerdict(repo, stagedDiff, { verdict: "rejected", reviewer: "codex", branch: "feat/HU-5675-solomon-backup", issues: [ISSUE] });
    process.chdir(repo);
  });

  afterEach(() => {
    runnerSpy?.mockRestore();
    logSpy?.mockRestore();
    process.chdir(cwd0);
    process.exitCode = exit0;
    for (const [k, v] of Object.entries(env0)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("arbitrates with the configured backup's provider and model in the same command and names it in the ruling", async () => {
    const printed = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((...args) => printed.push(args.join(" ")));
    runnerSpy = vi.spyOn(defaultCommandRunner, "run").mockImplementation(async (cmd) => {
      const bin = path.basename(cmd);
      if (bin === "agy") return { exitCode: 1, stdout: "", stderr: QUOTA_ERROR };
      if (bin === "opencode") {
        return { exitCode: 0, stdout: JSON.stringify({ ruling: "approve", reasoning: "MARKER_HU5675_CLI_OK" }), stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: `unexpected agent binary: ${bin}` };
    });

    const res = await withKarajanHome(home, () => solomonCommand({
      config: { projectDir: repo, ...makeConfig({ fallback: { provider: "opencode", model: "o-fast" } }) },
      logger,
      flags: { position: "MARKER_HU5675_CLI_POS" },
    }));

    const opencodeCall = runnerSpy.mock.calls.find(([cmd]) => path.basename(cmd) === "opencode");
    const check = await checkVerdict(repo, stagedDiff);

    expect(res).toMatchObject({ ruling: "approve", solomon: "opencode", reasoning: "MARKER_HU5675_CLI_OK" });
    expect(process.exitCode).toBe(0);
    expect(modelArg(opencodeCall?.[1] ?? [])).toBe("o-fast");
    expect(check.ok).toBe(true);
    expect(check.verdict?.reviewer).toBe("solomon:opencode");
    expect(printed.join("\n")).toContain("Solomon (opencode)");
  });
});
