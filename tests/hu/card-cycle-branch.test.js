// HU-5923 (ADR 0090): card-cycle branch-card guards for kj test and kj code — another card's branch and a branch with no card.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { appendCardEvent } from "../../src/hu/card-events.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"),
]);

const [CARD_ID, BRANCH, TEST, SRC] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (rolesOverride = {}) => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: {
    coder: { provider: "claude", model: "claude-sonnet-4-6" },
    reviewer: { provider: "codex", model: "gpt-5.3-codex" },
    solomon: { provider: "gemini", model: "gemini-3-pro" },
    ...rolesOverride,
  },
});
const writeContract = (body = TEST_V1, red = "verified") => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }], red, at: "2026-12-20T00:00:00.000Z",
  }));
};
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const firstCmd = (launch) => { const spec = launch.mock.calls[0]?.[0]; return typeof spec === "string" ? spec : spec?.command ?? ""; };
const redRunner = () => vi.fn(({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
  return { exitCode: 1, output: "" };
});
const testerDeps = (createAgentFn, launch = mkLaunch()) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  takeCard: vi.fn(), createAgent: createAgentFn, runTestFiles: redRunner(), launch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-branch-"), mkTmp("kj-branch-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_ROUTE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("branch-card guards for kj test and kj code", () => {
  it("checks that the branch names the card before staging tests and launching review, ignores it with no code, and accepts lowercase", async () => {
    const [otherCard, otherBranch, noCardBranch, lowerBranch] = ["HU-59230", "feat/HU-59230-other", "feat/no-card-here", "feat/hu-5923-lower"];
    await savePlan(dir, { planId: "p-5923", version: 2, hus: [
      { id: "hu_5923", short_id: CARD_ID, title: "MARKER_ROUTE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] },
      { id: "hu_59230", short_id: otherCard, title: "MARKER_OTHER_CARD", status: "running", acceptance_criteria: ["Given MARKER_OTHER_AC"] },
    ] });
    writeContract(TEST_V1, "unverified");
    const stagedNames = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
    const runRetry = (tag, launch) => {
      appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "fix", reasoning: `MARKER_BRANCH_${tag}` } });
      const agent = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, `${TEST_V1}// ${tag}\n`); return { ok: true, exitCode: 0, output: "done", provider: "gemini" }; }) }));
      return testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, cycle: true }, deps: testerDeps(agent, launch) });
    };
    const [lNoImpl, lOther, lNoCard, lLower, lOwn] = Array.from({ length: 5 }, mkLaunch);
    git("checkout", "-qb", "feat/no-card-first");
    const rNoImpl = await runRetry("MARKER_NO_IMPL", lNoImpl);
    git("checkout", "-qb", otherBranch);
    put(SRC, "export const MARKER_VAL = 'STAGED_CODE';\n");
    git("add", SRC);
    const rOther = await runRetry("MARKER_OTHER_BRANCH", lOther);
    const stagedOther = stagedNames();
    git("checkout", "-qb", noCardBranch);
    const rNoCard = await runRetry("MARKER_NO_CARD_BRANCH", lNoCard);
    const stagedNoCard = stagedNames();
    git("checkout", "-qb", lowerBranch);
    const rLower = await runRetry("MARKER_LOWER_BRANCH", lLower);
    const stagedLower = git("diff", "--cached", "--", TEST);
    git("checkout", "-q", BRANCH);
    const rOwn = await runRetry("MARKER_OWN_BRANCH", lOwn);
    const stagedOwn = git("diff", "--cached", "--", TEST);
    expect(rNoImpl.cycle.stop).toBeUndefined();
    expect(firstCmd(lNoImpl)).toBe(`kj code --card ${CARD_ID} --brief --cycle`);
    expect(lOther).not.toHaveBeenCalled();
    expect(rOther.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(rOther.cycle.reason).toContain(otherBranch);
    expect(rOther.cycle.reason.replaceAll(otherBranch, "")).toMatch(new RegExp(otherCard, "i"));
    expect(rOther.cycle.reason.replaceAll(otherBranch, "").replaceAll(new RegExp(otherCard, "gi"), "")).toContain(CARD_ID);
    expect(stagedOther).toEqual([SRC]);
    expect(lNoCard).not.toHaveBeenCalled();
    expect(rNoCard.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(rNoCard.cycle.reason).toContain(noCardBranch);
    expect(rNoCard.cycle.reason).toContain(CARD_ID);
    expect(stagedNoCard).toEqual([SRC]);
    expect(rLower.cycle.stop).toBeUndefined();
    expect(firstCmd(lLower)).toBe("kj review --staged --cycle");
    expect(stagedLower).toContain("MARKER_LOWER_BRANCH");
    expect(rOwn.cycle.stop).toBeUndefined();
    expect(firstCmd(lOwn)).toBe("kj review --staged --cycle");
    expect(stagedOwn).toContain("MARKER_OWN_BRANCH");
  });

  it("stops kj code --card <id> --cycle as an anomaly naming the branch and its card on another card's or cardless branch without calling the coder", async () => {
    const [otherCard, otherBranch, noCardBranch, lowerBranch] = ["HU-59230", "feat/HU-59230-other", "feat/no-card-here", "feat/hu-5923-lower"];
    await savePlan(dir, { planId: "p-5923", version: 2, hus: [
      { id: "hu_5923", short_id: CARD_ID, title: "MARKER_ROUTE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] },
      { id: "hu_59230", short_id: otherCard, title: "MARKER_OTHER_CARD", status: "running", acceptance_criteria: ["Given MARKER_OTHER_AC"] },
    ] });
    writeContract();
    const runTask = vi.fn(async () => {
      put(SRC, "export const MARKER_VAL = 'CODED_ON_OWN';\n");
      return { ok: true, exitCode: 0, output: "done", provider: "claude" };
    });
    createAgent.mockImplementation(() => ({ runTask }));
    const [lOther, lNoCard, lLower] = [mkLaunch(), mkLaunch(), mkLaunch()];
    git("checkout", "-qb", otherBranch);
    const rOther = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch: lOther } });
    const callsAfterOther = [createAgent.mock.calls.length, runTask.mock.calls.length];
    git("checkout", "-qb", noCardBranch);
    const rNoCard = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch: lNoCard } });
    const callsAfterNoCard = [createAgent.mock.calls.length, runTask.mock.calls.length];
    git("checkout", "-qb", lowerBranch);
    const rLower = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch: lLower } });
    expect(callsAfterOther).toEqual([0, 0]);
    expect(lOther).not.toHaveBeenCalled();
    expect(rOther.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(rOther.cycle.reason).toContain(otherBranch);
    expect(rOther.cycle.reason.replaceAll(otherBranch, "")).toMatch(new RegExp(otherCard, "i"));
    expect(rOther.cycle.reason.replaceAll(otherBranch, "").replaceAll(new RegExp(otherCard, "gi"), "")).toContain(CARD_ID);
    expect(callsAfterNoCard).toEqual([0, 0]);
    expect(lNoCard).not.toHaveBeenCalled();
    expect(rNoCard.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(rNoCard.cycle.reason).toContain(noCardBranch);
    expect(rNoCard.cycle.reason).toContain(CARD_ID);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(rLower.cycle.stop).toBeUndefined();
    expect(firstCmd(lLower)).toBe("kj review --staged --cycle");
  });
});
