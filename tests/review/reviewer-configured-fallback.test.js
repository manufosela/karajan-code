// HU-5674: on reviewer quota or rate-limit exhaustion, kj review --staged switches to roles.reviewer.fallback
// (provider + model, walking fallback.fallback up to MAX_CHAIN_LINKS), skips backups that are coder or host
// and says so, falls through to today's candidate failover when none remain, and changes nothing without one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { MAX_CHAIN_LINKS } from "../../src/brain/role-fallback-chain.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { defaultCommandRunner } from "../../src/infrastructure/command-runner.js";
import { generatePlanId } from "../../src/plan/plan-id.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { loadVerdict } from "../../src/review/verdict-store.js";
import { withKarajanHome } from "../../src/utils/paths.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const DIFF = "diff --git a/x.js b/x.js\n+const ok = true;\n";
const QUOTA_ERROR = "ERROR: You've hit your usage limit. Upgrade to Pro or try again at Aug 8th, 2026 6:55 AM.";
const RATE_LIMIT_ERROR = "429 Too Many Requests: rate limit exceeded";
const APPROVED_JSON = (summary = "MARKER_HU5674_OK") => JSON.stringify({
  approved: true, blocking_issues: [], non_blocking_suggestions: [], summary, confidence: 0.92,
});

const failingAgent = (error) => ({ reviewTask: vi.fn(async () => ({ ok: false, error })) });
const throwingAgent = (err) => ({ reviewTask: vi.fn(async () => { throw err; }) });
const approvingAgent = (summary = "MARKER_HU5674_OK") => ({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED_JSON(summary) })) });
const logged = (log, ...levels) => levels.flatMap((lvl) => log[lvl].mock.calls.flat()).map(String).join("\n");
const chainOf = (links) => links.reduceRight((fallback, entry) => (fallback ? { ...entry, fallback } : { ...entry }), undefined);
const authStatuses = (...names) => names.map((name) => ({ name, installed: true, authenticated: true }));
const modelArg = (args) => (args.includes("--model") ? args[args.indexOf("--model") + 1] ?? null : null);
const makeConfig = ({ coder = "claude", provider = "codex", model = "gpt-5.4-mini", fallback } = {}) => ({
  roles: { coder: { provider: coder }, reviewer: { provider, model, ...(fallback ? { fallback } : {}) } },
});

let dir, logger;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-rev-backup-"));
  logger = createNoopLogger();
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function makeHarness({ agents, statuses = [], hostAgent = "claude", config }) {
  const calls = [];
  const acted = [];
  const createAgentFn = vi.fn((provider, cfg) => {
    calls.push([provider, cfg?.roles?.reviewer?.model ?? null]);
    const agent = agents[provider];
    if (!agent) throw new Error(`unexpected reviewer requested: ${provider}`);
    return agent;
  });
  return {
    calls,
    acted,
    run: () => runOneShotReview({
      diff: DIFF, task: "review", config, logger, projectDir: dir, hostAgent, createAgentFn,
      detectAgents: async () => Object.keys(agents).map((name) => ({ name, available: true })),
      candidateStatusFn: async () => statuses,
      recordActive: (entry) => acted.push(entry),
    }),
  };
}

describe("reviewer configured fallback on quota exhaustion (HU-5674)", () => {
  it("uses roles.reviewer.fallback (provider and model) ahead of authenticated candidates and names it in the verdict", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), agy: approvingAgent("MARKER_HU5674_QUOTA_BACKUP"), copilot: approvingAgent("MARKER_HU5674_CANDIDATE") };
    const harness = makeHarness({
      agents,
      statuses: authStatuses("codex", "copilot"),
      config: makeConfig({ fallback: { provider: "agy", model: "gemini-3-pro" } }),
    });

    const record = await harness.run();
    const stored = await loadVerdict(dir, record.diffHash);

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_QUOTA_BACKUP" });
    expect(stored?.reviewer).toBe("agy");
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", "gemini-3-pro"]]);
    expect(agents.copilot.reviewTask).not.toHaveBeenCalled();
    expect(harness.acted).toEqual([{ role: "reviewer", declared: "codex", acting: "agy" }]);
  });

  it("switches to roles.reviewer.fallback on rate-limit exhaustion and drops the primary model when the backup pins none", async () => {
    const agents = { codex: failingAgent(RATE_LIMIT_ERROR), agy: approvingAgent("MARKER_HU5674_RATE_LIMIT") };
    const harness = makeHarness({ agents, config: makeConfig({ fallback: { provider: "agy" } }) });

    const record = await harness.run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_RATE_LIMIT" });
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", null]]);
    expect(agents.agy.reviewTask).toHaveBeenCalledTimes(1);
  });

  it("switches to the configured backup on AccountsExhaustedError while letting unrelated errors propagate", async () => {
    const config = makeConfig({ fallback: { provider: "agy", model: "gemini-3-pro" } });
    const unusedBackup = approvingAgent();
    const crashHarness = makeHarness({ agents: { codex: throwingAgent(new Error("MARKER_HU5674_CRASH")), agy: unusedBackup }, config });
    await expect(crashHarness.run()).rejects.toThrow("MARKER_HU5674_CRASH");
    expect(unusedBackup.reviewTask).not.toHaveBeenCalled();

    const exhaustedErr = new AccountsExhaustedError("accounts: every codex account is out of its limit: a until 2026-12-14T17:00:00.000Z");
    const accountsHarness = makeHarness({ agents: { codex: throwingAgent(exhaustedErr), agy: approvingAgent("MARKER_HU5674_ACCOUNTS_BACKUP") }, config });
    const record = await accountsHarness.run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_ACCOUNTS_BACKUP" });
    expect(accountsHarness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", "gemini-3-pro"]]);
  });

  it("walks fallback.fallback in order with each link's provider and model when earlier backups hit quota or rate limits", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), opencode: failingAgent(RATE_LIMIT_ERROR), agy: approvingAgent("MARKER_HU5674_CHAIN_OK") };
    const harness = makeHarness({
      agents,
      config: makeConfig({ fallback: chainOf([{ provider: "opencode", model: "o-fast" }, { provider: "agy", model: "gemini-3-pro" }]) }),
    });

    const record = await harness.run();
    const stored = await loadVerdict(dir, record.diffHash);

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_CHAIN_OK" });
    expect(stored?.reviewer).toBe("agy");
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ["opencode", "o-fast"], ["agy", "gemini-3-pro"]]);
  });

  it("walks at most MAX_CHAIN_LINKS configured links and ignores links past the cap", async () => {
    const links = Array.from({ length: MAX_CHAIN_LINKS + 1 }, (_, i) => ({ provider: `backup${i + 1}`, model: `model-${i + 1}` }));
    const agents = {
      codex: failingAgent(QUOTA_ERROR),
      ...Object.fromEntries(links.slice(0, MAX_CHAIN_LINKS).map((l) => [l.provider, failingAgent(QUOTA_ERROR)])),
      [links[MAX_CHAIN_LINKS].provider]: approvingAgent("MARKER_HU5674_OVER_CAP"),
      copilot: approvingAgent("MARKER_HU5674_AFTER_CAP"),
    };
    const harness = makeHarness({ agents, statuses: authStatuses("codex", "copilot"), config: makeConfig({ fallback: chainOf(links) }) });

    const record = await harness.run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "copilot", summary: "MARKER_HU5674_AFTER_CAP" });
    expect(agents[links[MAX_CHAIN_LINKS].provider].reviewTask).not.toHaveBeenCalled();
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ...links.slice(0, MAX_CHAIN_LINKS).map((l) => [l.provider, l.model]), ["copilot", null]]);
  });

  it("skips a configured backup that is the coder's agent, says so, and continues with the next link", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), claude: approvingAgent(), agy: approvingAgent("MARKER_HU5674_AFTER_CODER_SKIP") };
    const harness = makeHarness({
      agents,
      hostAgent: "gemini",
      config: makeConfig({ coder: "claude", fallback: chainOf([{ provider: "claude", model: "sonnet" }, { provider: "agy", model: "gemini-3-pro" }]) }),
    });

    const record = await harness.run();
    const logs = logged(logger, "warn", "info");

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_AFTER_CODER_SKIP" });
    expect(agents.claude.reviewTask).not.toHaveBeenCalled();
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", "gemini-3-pro"]]);
    expect(logs).toContain("claude");
    expect(logs).toMatch(/coder/i);
    expect(logs).toMatch(/skip|ignor|omiti|salta|never|refus|own work/i);
  });

  it("skips a configured backup that is the host agent, says so, and continues with the next link", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), claude: approvingAgent(), agy: approvingAgent("MARKER_HU5674_AFTER_HOST_SKIP") };
    const harness = makeHarness({
      agents,
      hostAgent: "claude",
      config: makeConfig({ coder: "opencode", fallback: chainOf([{ provider: "claude", model: "opus" }, { provider: "agy", model: "gemini-3-pro" }]) }),
    });

    const record = await harness.run();
    const logs = logged(logger, "warn", "info");

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_AFTER_HOST_SKIP" });
    expect(agents.claude.reviewTask).not.toHaveBeenCalled();
    expect(harness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", "gemini-3-pro"]]);
    expect(logs).toContain("claude");
    expect(logs).toMatch(/host/i);
    expect(logs).toMatch(/skip|ignor|omiti|salta|never|refus|own work/i);
  });

  it("falls back to the first authenticated candidate when every configured link is skipped or also out of quota", async () => {
    const skippedAgents = { codex: failingAgent(QUOTA_ERROR), claude: approvingAgent(), opencode: approvingAgent(), copilot: approvingAgent("MARKER_HU5674_AFTER_SKIPS") };
    const skippedHarness = makeHarness({
      agents: skippedAgents,
      hostAgent: "claude",
      statuses: authStatuses("codex", "claude", "opencode", "copilot"),
      config: makeConfig({ coder: "opencode", fallback: chainOf([{ provider: "claude" }, { provider: "opencode" }]) }),
    });
    const afterSkips = await skippedHarness.run();

    expect(afterSkips).toMatchObject({ verdict: "approved", reviewer: "copilot", summary: "MARKER_HU5674_AFTER_SKIPS" });
    expect(skippedAgents.claude.reviewTask).not.toHaveBeenCalled();
    expect(skippedAgents.opencode.reviewTask).not.toHaveBeenCalled();
    expect(skippedHarness.calls).toEqual([["codex", "gpt-5.4-mini"], ["copilot", null]]);

    const exhaustedAgents = { codex: failingAgent(QUOTA_ERROR), agy: failingAgent(QUOTA_ERROR), copilot: approvingAgent("MARKER_HU5674_AFTER_QUOTA") };
    const exhaustedHarness = makeHarness({
      agents: exhaustedAgents,
      statuses: authStatuses("codex", "agy", "copilot"),
      config: makeConfig({ fallback: { provider: "agy", model: "gemini-3-pro" } }),
    });
    const afterExhausted = await exhaustedHarness.run();

    expect(afterExhausted).toMatchObject({ verdict: "approved", reviewer: "copilot", summary: "MARKER_HU5674_AFTER_QUOTA" });
    expect(exhaustedAgents.agy.reviewTask).toHaveBeenCalledTimes(1);
    expect(exhaustedHarness.calls).toEqual([["codex", "gpt-5.4-mini"], ["agy", "gemini-3-pro"], ["copilot", null]]);
  });

  it("shows the candidate menu when every configured link is skipped or out of quota and no authenticated candidate remains", async () => {
    const agents = { codex: failingAgent(QUOTA_ERROR), claude: approvingAgent(), agy: failingAgent(RATE_LIMIT_ERROR) };
    const harness = makeHarness({
      agents,
      hostAgent: "claude",
      statuses: [
        ...authStatuses("codex", "agy"),
        { name: "copilot", installed: true, authenticated: false, tier: "gratis", login: "copilot login" },
      ],
      config: makeConfig({ coder: "opencode", fallback: chainOf([{ provider: "claude", model: "opus" }, { provider: "agy", model: "gemini-3-pro" }]) }),
    });

    await expect(harness.run()).rejects.toThrow(/candidato[\s\S]*copilot[\s\S]*copilot login/i);
    expect(agents.claude.reviewTask).not.toHaveBeenCalled();
  });

  it("does not switch on non-quota errors from the primary or a configured backup", async () => {
    const authAgents = { codex: failingAgent("401 Unauthorized: token expired"), agy: approvingAgent() };
    const authHarness = makeHarness({ agents: authAgents, config: makeConfig({ fallback: { provider: "agy", model: "gemini-3-pro" } }) });
    await expect(authHarness.run()).rejects.toThrow(/401 Unauthorized/);
    expect(authAgents.agy.reviewTask).not.toHaveBeenCalled();

    const backupFailAgents = { codex: failingAgent(QUOTA_ERROR), agy: failingAgent("MARKER_HU5674_BACKUP_BOOM"), opencode: approvingAgent(), copilot: approvingAgent() };
    const backupFailHarness = makeHarness({
      agents: backupFailAgents,
      statuses: authStatuses("copilot"),
      config: makeConfig({ fallback: chainOf([{ provider: "agy", model: "gemini-3-pro" }, { provider: "opencode" }]) }),
    });
    await expect(backupFailHarness.run()).rejects.toThrow(/reviewer agy failed: MARKER_HU5674_BACKUP_BOOM/);
    expect(backupFailAgents.opencode.reviewTask).not.toHaveBeenCalled();
    expect(backupFailAgents.copilot.reviewTask).not.toHaveBeenCalled();
  });

  it("keeps today's candidate failover and menu unchanged without roles.reviewer.fallback configured", async () => {
    const withCandidate = makeHarness({
      agents: { codex: failingAgent(QUOTA_ERROR), copilot: approvingAgent("MARKER_HU5674_DEFAULT_FALLBACK") },
      statuses: authStatuses("codex", "copilot"),
      config: makeConfig(),
    });
    const record = await withCandidate.run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "copilot", summary: "MARKER_HU5674_DEFAULT_FALLBACK" });
    expect(withCandidate.calls).toEqual([["codex", "gpt-5.4-mini"], ["copilot", null]]);
    expect(withCandidate.acted).toEqual([{ role: "reviewer", declared: "codex", acting: "copilot" }]);

    const noCandidate = makeHarness({
      agents: { codex: failingAgent(QUOTA_ERROR) },
      statuses: [{ name: "codex", installed: true, authenticated: true }, { name: "copilot", installed: true, authenticated: false, tier: "gratis", login: "copilot login" }],
      config: makeConfig(),
    });
    await expect(noCandidate.run()).rejects.toThrow(/candidato[\s\S]*copilot login/i);
  });
});

describe("kj review --staged with roles.reviewer.fallback (HU-5674)", () => {
  const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "GEMINI_CLI", "OPENCODE", "KJ_PLANS_DIR"];
  let repo, home, cwd0, exit0, env0, runnerSpy, logSpy;

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-staged-backup-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-staged-home-"));
    [cwd0, exit0, env0] = [process.cwd(), process.exitCode, Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))];
    process.env.CLAUDECODE = "1";
    for (const k of ENV_KEYS.slice(1)) delete process.env[k];
    process.exitCode = 0;

    const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    fs.writeFileSync(path.join(repo, "README.md"), "base\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/HU-5674-reviewer-backup");
    fs.writeFileSync(path.join(repo, "README.md"), "updated for MARKER_HU5674_STAGED\n");
    git("add", "README.md");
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

  it("gives the verdict with the configured backup's provider and model in the same command and names it", async () => {
    const printed = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((...args) => printed.push(args.join(" ")));
    runnerSpy = vi.spyOn(defaultCommandRunner, "run").mockImplementation(async (cmd) => {
      const bin = path.basename(cmd);
      if (bin === "codex") return { exitCode: 1, stdout: "", stderr: QUOTA_ERROR };
      if (bin === "agy") return { exitCode: 0, stdout: JSON.stringify({ status: "SUCCESS", response: APPROVED_JSON("MARKER_HU5674_STAGED_OK") }), stderr: "" };
      return { exitCode: 1, stdout: "", stderr: `unexpected agent binary: ${bin}` };
    });

    const record = await withKarajanHome(home, async () => {
      await savePlan(repo, {
        version: 2, planId: generatePlanId(), name: "backlog", task: "t", status: "ready", createdAt: new Date().toISOString(),
        hus: [{ id: "hu_HU-5674", short_id: "HU-5674", title: "reviewer backup", status: "running", complexity: { tier: "standard", reason: "test" } }],
      });
      const config = {
        projectDir: repo, coder: "claude", reviewer: "codex",
        ...makeConfig({ fallback: { provider: "agy", model: "gemini-3-pro" } }),
      };
      return reviewGateCommand({ config, logger, flags: { staged: true, sonar: false } });
    });

    const agyCall = runnerSpy.mock.calls.find(([cmd]) => path.basename(cmd) === "agy");
    const stored = await loadVerdict(repo, record.diffHash);

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", summary: "MARKER_HU5674_STAGED_OK" });
    expect(process.exitCode).toBe(0);
    expect(modelArg(agyCall?.[1] ?? [])).toBe("gemini-3-pro");
    expect(stored?.reviewer).toBe("agy");
    expect(printed.join("\n")).toContain("APPROVED by agy");
  });
});
