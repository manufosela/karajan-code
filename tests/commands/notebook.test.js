// HU-5699: kj notebook --card has coder, reviewer and Solomon agree a card contract before the tests.
import { execFileSync } from "node:child_process";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { notebookCommand } from "../../src/commands/notebook.js";

let repo, logger;
const extraDirs = [];
const makeCard = (overrides = {}) => ({
  huId: "HU-7",
  title: "MARKER_CARD_TITLE",
  section: "## Card HU-7 — MARKER_CARD_TITLE",
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_CRITERION_1" }],
  external: false,
  tier: "standard",
  ...overrides,
});
const makeConfig = (projectDir = repo) => ({
  projectDir,
  coder: "claude",
  reviewer: "codex",
  roles: {
    coder: { provider: "claude", model: "claude-sonnet-4-6" },
    reviewer: { provider: "codex", model: "gpt-5.4" },
    solomon: { provider: "agy", model: "gemini-3-pro" },
  },
});
const turnReply = (provider, payload) => ({
  ok: true,
  exitCode: 0,
  provider,
  output: JSON.stringify({ agree: false, use_cases: [], corner_cases: [], security: [], rules: [], ...payload }),
});
const agreeReply = (provider) => turnReply(provider, { agree: true });
function makeAgents(scripts) {
  const queues = Object.fromEntries(Object.entries(scripts).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  const turns = [];
  const createAgent = vi.fn((provider) => {
    const invoke = vi.fn(async (args) => {
      const prompt = typeof args === "string" ? args : (args?.prompt ?? "");
      const role = typeof args === "string" ? undefined : args?.role;
      turns.push({ provider, role, prompt });
      const entry = queues[provider];
      if (typeof entry === "function") return entry({ provider, role, prompt, turns });
      const next = entry?.shift();
      return typeof next === "function" ? next({ provider, role, prompt, turns }) : (next ?? agreeReply(provider));
    });
    return { reviewTask: invoke, runTask: invoke };
  });
  return { createAgent, turns };
}
const makeDeps = (createAgent, cardValue = makeCard()) => ({
  resolveCardContext: vi.fn(async () => cardValue),
  assertAgentsAvailable: vi.fn(async () => {}),
  createAgent,
});
const allLogs = (log) => ["info", "warn", "error", "debug"].flatMap((l) => log[l]?.mock?.calls?.flat() ?? []).join("\n");
const notebookPath = (id, dir = repo) => join(dir, ".karajan", "notebooks", `${id}.md`);
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-notebook-"));
  logger = createNoopLoggerWithContext();
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".karajan/*\n");
  writeFileSync(join(repo, "README.md"), "# repo\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
});
afterEach(() => {
  process.exitCode = undefined;
  rmSync(repo, { recursive: true, force: true });
  while (extraDirs.length) rmSync(extraDirs.pop(), { recursive: true, force: true });
});

describe("kj notebook --card (HU-5699)", () => {
  it("asks coder, reviewer and Solomon in turn with card and notebook so far, and ends with Contract and three signatures", async () => {
    const { createAgent, turns } = makeAgents({
      claude: [turnReply("claude", { use_cases: ["MARKER_UC_1"], security: ["MARKER_SEC_1"] }), agreeReply("claude")],
      codex: [turnReply("codex", { corner_cases: ["MARKER_CORNER_1"] }), agreeReply("codex")],
      agy: [turnReply("agy", { rules: ["MARKER_RULE_1"] }), agreeReply("agy")],
    });
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });

    expect(result).toMatchObject({ ok: true, agreed: true, card: "HU-7" });
    expect(process.exitCode ?? 0).toBe(0);
    expect(turns.map((t) => t.provider)).toEqual(["claude", "codex", "agy", "claude", "codex", "agy"]);
    expect(turns.every((t) => t.prompt.includes("HU-7") && t.prompt.includes("MARKER_CARD_TITLE") && t.prompt.includes("MARKER_CRITERION_1"))).toBe(true);
    expect(turns.every((t) => /use case/i.test(t.prompt) && /corner case/i.test(t.prompt) && /security/i.test(t.prompt) && /rule/i.test(t.prompt))).toBe(true);
    expect(turns[1].prompt).toContain("MARKER_UC_1");
    expect(turns[1].prompt).toContain("MARKER_SEC_1");
    expect(turns[2].prompt).toContain("MARKER_CORNER_1");
    expect(turns[3].prompt).toContain("MARKER_RULE_1");

    expect(existsSync(notebookPath("HU-7"))).toBe(true);
    const md = readFileSync(notebookPath("HU-7"), "utf8");
    const contractAt = md.search(/^#{1,3}\s+Contract\b/im);
    expect(contractAt).toBeGreaterThan(-1);
    const tail = md.slice(contractAt);
    expect(tail).toContain("MARKER_UC_1");
    expect(tail).toContain("MARKER_SEC_1");
    expect(tail).toContain("MARKER_CORNER_1");
    expect(tail).toContain("MARKER_RULE_1");
    expect(tail).not.toMatch(/^#{1,3}\s+Round\b/im);
    const tailLines = tail.split("\n");
    expect(tailLines.some((l) => /coder/i.test(l) && l.includes("claude") && l.includes("claude-sonnet-4-6"))).toBe(true);
    expect(tailLines.some((l) => /reviewer/i.test(l) && l.includes("codex") && l.includes("gpt-5.4"))).toBe(true);
    expect(tailLines.some((l) => /solomon/i.test(l) && l.includes("agy") && l.includes("gemini-3-pro"))).toBe(true);
  });

  it("opens a notebook and agrees a Contract with three signatures on a deep card too", async () => {
    const { createAgent, turns } = makeAgents({
      claude: [turnReply("claude", { use_cases: ["MARKER_DEEP_UC"] }), agreeReply("claude")],
      codex: [turnReply("codex", { security: ["MARKER_DEEP_SEC"] }), agreeReply("codex")],
      agy: [turnReply("agy", { rules: ["MARKER_DEEP_RULE"] }), agreeReply("agy")],
    });
    const result = await notebookCommand({
      config: makeConfig(),
      logger,
      flags: { card: "HU-8" },
      deps: makeDeps(createAgent, makeCard({ huId: "HU-8", tier: "deep" })),
    });

    expect(result).toMatchObject({ ok: true, agreed: true, card: "HU-8" });
    expect(turns.map((t) => t.provider)).toEqual(["claude", "codex", "agy", "claude", "codex", "agy"]);
    expect(existsSync(notebookPath("HU-8"))).toBe(true);
    const md = readFileSync(notebookPath("HU-8"), "utf8");
    expect(md).toMatch(/^#{1,3}\s+Contract\b/im);
    expect(md).toContain("MARKER_DEEP_UC");
    expect(md).toContain("MARKER_DEEP_SEC");
    expect(md).toContain("MARKER_DEEP_RULE");
  });

  it("stops at the round limit without agreement, says so, exits non-zero, and keeps the debate with no signed Contract", async () => {
    const { createAgent, turns } = makeAgents({
      claude: [turnReply("claude", { use_cases: ["MARKER_DEBATE_UC"] })],
      codex: () => turnReply("codex", { agree: false, corner_cases: ["MARKER_OPEN_DISPUTE"] }),
      agy: [turnReply("agy", { rules: ["MARKER_DEBATE_RULE"] })],
    });
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });

    expect(result).toMatchObject({ ok: false, agreed: false });
    expect(process.exitCode).toBe(1);
    expect(turns.length).toBeGreaterThanOrEqual(6);
    expect(turns.length % 3).toBe(0);
    expect(`${result.error ?? ""}\n${allLogs(logger)}`).toMatch(/agree|agreement|consensus|round/i);
    expect(existsSync(notebookPath("HU-7"))).toBe(true);
    const md = readFileSync(notebookPath("HU-7"), "utf8");
    expect(md).toContain("MARKER_DEBATE_UC");
    expect(md).toContain("MARKER_OPEN_DISPUTE");
    expect(md).toContain("MARKER_DEBATE_RULE");
    expect(md).not.toMatch(/^#{1,3}\s+Contract\b/im);
    expect(md).not.toMatch(/^#{1,3}\s+Signatures?\b/im);
  });

  it("gets no notebook on a trivial card and says it does not apply", async () => {
    const { createAgent } = makeAgents({});
    const result = await notebookCommand({
      config: makeConfig(),
      logger,
      flags: { card: "HU-9" },
      deps: makeDeps(createAgent, makeCard({ huId: "HU-9", tier: "trivial" })),
    });

    expect(result.ok).toBe(true);
    expect(process.exitCode ?? 0).toBe(0);
    expect(createAgent).not.toHaveBeenCalled();
    expect(existsSync(notebookPath("HU-9"))).toBe(false);
    expect(allLogs(logger)).toMatch(/trivial/i);
    expect(allLogs(logger)).toMatch(/not apply|does not apply|no notebook/i);
  });

  it("reports a failing agent by name, exits non-zero, and never writes a signature for it", async () => {
    const { createAgent } = makeAgents({
      claude: [turnReply("claude", { use_cases: ["MARKER_BEFORE_FAIL"] })],
      codex: [{ ok: false, exitCode: 1, provider: "codex", error: "503 Service Unavailable" }],
      agy: [agreeReply("agy")],
    });
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });

    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(`${result.error ?? ""}\n${allLogs(logger)}`).toContain("codex");
    const md = existsSync(notebookPath("HU-7")) ? readFileSync(notebookPath("HU-7"), "utf8") : "";
    expect(md).not.toMatch(/^#{1,3}\s+Contract\b/im);
    expect(md).not.toMatch(/^#{1,3}\s+Signatures?\b/im);
    expect(md).not.toMatch(/\bsigned\b/i);
  });

  it.each([
    ["quota error output", "agy", {
      claude: [turnReply("claude", { use_cases: ["MARKER_BEFORE_QUOTA"] })],
      codex: [turnReply("codex", { corner_cases: ["MARKER_BEFORE_QUOTA_2"] })],
      agy: [{ ok: false, exitCode: 1, provider: "agy", error: "You've hit your usage limit · resets 5pm" }],
    }],
    ["AccountsExhaustedError throw", "codex", {
      claude: [turnReply("claude", { use_cases: ["MARKER_BEFORE_ACCOUNTS"] })],
      codex: [() => { throw new AccountsExhaustedError("accounts: every codex account is out of its limit: work until 2026-12-14T19:00:00.000Z"); }],
      agy: [agreeReply("agy")],
    }],
  ])("reports an agent out of quota (%s) by name and never writes a signature for it", async (_label, agentName, scripts) => {
    const { createAgent } = makeAgents(scripts);
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });

    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    const reported = `${result.error ?? ""}\n${allLogs(logger)}`;
    expect(reported).toContain(agentName);
    expect(reported).toMatch(/quota|limit/i);
    const md = existsSync(notebookPath("HU-7")) ? readFileSync(notebookPath("HU-7"), "utf8") : "";
    expect(md).not.toMatch(/^#{1,3}\s+Contract\b/im);
    expect(md).not.toMatch(/^#{1,3}\s+Signatures?\b/im);
    expect(md).not.toMatch(/\bsigned\b/i);
  });

  it("writes the notebook inside the lane worktree's .karajan without creating a commit or touching the main repo", async () => {
    const laneDir = mkdtempSync(join(tmpdir(), "kj-notebook-lane-"));
    extraDirs.push(laneDir);
    rmSync(laneDir, { recursive: true, force: true });
    git(repo, "worktree", "add", "-q", "-b", "feat/hu-7-lane", laneDir);
    const headBefore = git(laneDir, "rev-parse", "HEAD").trim();
    const { createAgent } = makeAgents({
      claude: [turnReply("claude", { use_cases: ["MARKER_LANE_UC"] }), agreeReply("claude")],
      codex: [agreeReply("codex"), agreeReply("codex")],
      agy: [agreeReply("agy"), agreeReply("agy")],
    });
    const result = await notebookCommand({ config: makeConfig(laneDir), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });

    expect(result).toMatchObject({ ok: true, agreed: true, card: "HU-7" });
    expect(existsSync(notebookPath("HU-7", laneDir))).toBe(true);
    expect(existsSync(notebookPath("HU-7", repo))).toBe(false);
    expect(git(laneDir, "rev-parse", "HEAD").trim()).toBe(headBefore);
  });

  it("refuses an unsafe card id before calling any agent or writing a file", async () => {
    const { createAgent } = makeAgents({});
    const result = await notebookCommand({
      config: makeConfig(),
      logger,
      flags: { card: "../escape" },
      deps: makeDeps(createAgent, makeCard({ huId: "../escape" })),
    });

    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(createAgent).not.toHaveBeenCalled();
    expect(existsSync(join(repo, ".karajan", "escape.md"))).toBe(false);
  });

  it("says the lock is gone when it was removed during the debate, renaming nothing to find out, and keeps the run's result", async () => {
    const lock = join(repo, ".karajan", "notebooks", "HU-7.lock");
    const renames = vi.spyOn(fs, "renameSync");
    const { createAgent } = makeAgents({ claude: [() => { rmSync(lock); return agreeReply("claude"); }] });
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });
    const lockRenames = renames.mock.calls.filter(([from]) => String(from).includes("HU-7.lock"));
    renames.mockRestore();
    expect(result).toMatchObject({ ok: false, agreed: true, error: `HU-7: kj cannot free its lock: ${lock} is gone (moved or removed while kj worked): kj removed nothing` });
    expect(process.exitCode).toBe(1);
    expect(lockRenames).toEqual([]);
  });
});

describe("notebook timeout handover (HU-6350)", () => {
  const timedOut = { ok: false, timedOut: true, leftRunning: false, error: "Timed out after 2 minutes without output" };

  it("skips a backup without read-only mode and gives subsequent turns and signature to the next", async () => {
    const config = makeConfig();
    config.roles.coder.fallback = { provider: "aider", fallback: { provider: "codex" } };
    const { createAgent, turns } = makeAgents({ claude: [timedOut], codex: ({ role, turns }) => role === "coder" && turns.filter((t) => t.role === "coder" && t.provider === "codex").length === 1 ? turnReply("codex", { use_cases: ["MARKER_HANDOVER"] }) : agreeReply("codex") });
    const result = await notebookCommand({ config, logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });
    const logs = allLogs(logger);
    expect(result).toMatchObject({ ok: true, agreed: true });
    expect(turns.filter((turn) => turn.role === "coder").map((turn) => turn.provider)).toEqual(["claude", "codex", "codex"]);
    expect(logs.split("\n").some((line) => /claude/i.test(line) && /2 minutes/i.test(line) && /codex/i.test(line))).toBe(true);
    expect(logs).toMatch(/aider.*skip|skip.*aider/i);
    expect(readFileSync(notebookPath("HU-7"), "utf8")).toMatch(/coder[^\n]*codex/i);
  });

  it("fails with the provider and duration when no backup remains", async () => {
    const { createAgent } = makeAgents({ claude: [timedOut] });
    const result = await notebookCommand({ config: makeConfig(), logger, flags: { card: "HU-7" }, deps: makeDeps(createAgent) });
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(`${result.error}\n${allLogs(logger)}`).toMatch(/claude[^\n]*2 minutes/i);
    expect(readFileSync(notebookPath("HU-7"), "utf8")).not.toMatch(/^#{1,3}\s+Contract\b/im);
  });
});
