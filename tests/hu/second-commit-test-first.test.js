import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { cardState, checkTransition, deriveCardState } from "../../src/hu/card-flow.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { cycleCommit, cycleTest } from "../../src/hu/card-cycle-steps.js";
import { nextCommand } from "../../src/commands/next.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
const [{ createAgent }, { resolveCardContext }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/card-context.js"), import("../../src/commands/code.js"),
]);

const CARD = "HU-6262", BRANCH = `feat/${CARD}`, TEST = "tests/round.test.js", SRC = "src/app.js";
const RED = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(false).toBe(true); });\n";
const GREEN = "import { expect, it } from 'vitest';\nit('MARKER_GREEN', () => { expect(true).toBe(true); });\n";
const card = { huId: CARD, title: "MARKER_CARD", section: `## Card ${CARD}`, acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }], external: false, tier: "trivial", coderModel: null };
const hash = (s) => createHash("sha256").update(s).digest("hex");
const noPr = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };
let repo, plans, priorPlans, priorExit, logger;
const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
const cfg = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" }, link: { session_count: false } });
const contract = (red = "verified", body = RED) => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red, files: [{ path: TEST, sha256: hash(body) }] }));
};
const commitFirst = () => { put(SRC, "export const MARKER_APP = 1;\n"); git("add", SRC); git("commit", "-qm", "feat: first delivery"); };
const next = async (json = false) => {
  const lines = [];
  const result = await nextCommand({ config: cfg(), flags: { card: CARD, base: "main", json }, log: (s) => lines.push(s), runGh: noPr });
  return { result, text: lines.join("\n") };
};
const testerDeps = (body = RED) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST, body); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    const failed = body === RED;
    fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: failed ? "failed" : "passed", message: "", assertionResults: [{ status: failed ? "failed" : "passed", failureMessages: failed ? ["AssertionError: red"] : [] }] }] }));
    return { exitCode: failed ? 1 : 0, output: "" };
  }),
});

beforeEach(async () => {
  priorPlans = process.env.KJ_PLANS_DIR; priorExit = process.exitCode; process.exitCode = 0;
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-6262-")));
  plans = fs.mkdtempSync(path.join(os.tmpdir(), "kj-6262-plans-")); process.env.KJ_PLANS_DIR = plans;
  logger = createNoopLoggerWithContext();
  vi.clearAllMocks(); vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main"); git("config", "user.name", "MARKER_AUTHOR"); git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\n"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  git("add", "-A"); git("commit", "-qm", "chore: base"); git("checkout", "-qb", BRANCH);
  await savePlan(repo, { planId: "p-6262", version: 2, hus: [{ id: "hu_6262", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: "sw", acceptance_criteria: ["Given MARKER_AC"] }] });
  resolveCardContext.mockResolvedValue(card);
});
afterEach(() => {
  vi.restoreAllMocks(); process.exitCode = priorExit;
  if (priorPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = priorPlans;
  fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(plans, { recursive: true, force: true });
});

describe("HU-6262: test-first for the next commit", () => {
  it("keeps verified tests that pass on current code in code_written", async () => {
    commitFirst(); contract();
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", passesNow: true, files: [{ path: TEST, sha256: hash(RED) }] }));
    expect(deriveCardState({ contract: { red: "verified", passesNow: true, files: [{ path: TEST, sha256: hash(RED) }] }, changedFiles: [TEST], commitsAhead: 1 })).toBe("code_written");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
  });
  it.each([["verified", null], ["unverified", null], ["verified", { state: "open" }], ["unverified", { state: "open" }]])("derives red_again for %s red and PR %j", async (red, pr) => {
    commitFirst(); contract(red);
    const evidence = { contract: { red, files: [{ path: TEST, sha256: hash(RED) }] }, changedFiles: [TEST], commitsAhead: 1, pr };
    expect(deriveCardState(evidence)).toBe("red_again");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main", pr })).toBe("red_again");
  });

  it.each([
    ["source also changed", { changedFiles: [TEST, SRC] }],
    ["contract drift", { driftedFiles: [TEST] }],
    ["green", { contract: { red: "green", files: [{ path: TEST }] } }],
    ["unnamed file", { changedFiles: ["tests/other.test.js"] }],
  ])("retains code_written for %s", async (_label, extra) => {
    commitFirst(); contract();
    if (extra.changedFiles?.includes(SRC)) put(SRC, "export const MARKER_APP = 2;\n");
    if (extra.driftedFiles) put(TEST, GREEN);
    if (extra.contract) contract("green");
    if (extra.changedFiles?.includes("tests/other.test.js")) { fs.unlinkSync(path.join(repo, TEST)); put("tests/other.test.js", RED); }
    expect(deriveCardState({ contract: { red: "verified", files: [{ path: TEST }] }, changedFiles: [TEST], commitsAhead: 1, ...extra })).toBe("code_written");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
  });

  it.each([["verified", "red_checked"], ["unverified", "tests_written"]])("keeps first-round %s as %s", async (red, state) => {
    contract(red);
    expect(deriveCardState({ contract: { red, files: [{ path: TEST }] }, changedFiles: [TEST] })).toBe(state);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe(state);
  });

  it.each([["approved", "approved"], ["rejected", "rejected_1"]])("keeps the staged %s verdict", async (verdict, state) => {
    commitFirst(); contract(); git("add", TEST);
    await saveVerdict(repo, git("diff", "--cached"), { verdict, reviewer: "codex", branch: BRANCH, issues: [] });
    expect(deriveCardState({ contract: { red: "verified", files: [{ path: TEST }] }, changedFiles: [TEST], commitsAhead: 1, verdict: { verdict } })).toBe(state);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe(state);
  });

  it("preserves the open rejection's transition table", () => {
    expect(deriveCardState({ contract: { red: "verified", files: [{ path: TEST }] }, changedFiles: [TEST], commitsAhead: 1, rejections: 3 })).toBe("rejected_3");
    expect(checkTransition("rejected_1", "code_retry").legal).toBe(true);
    expect(checkTransition("rejected_1", "test_retry").legal).toBe(true);
    expect(checkTransition("rejected_1", "code").legal).toBe(false);
  });

  it("permits the retry on committed while still proposing the PR, and only the red-again steps", async () => {
    commitFirst();
    expect(checkTransition("committed", "test_retry")).toMatchObject({ legal: true, next: "pr" });
    expect((await next()).result.command).toBe(`kj pr --card ${CARD}`);
    expect(["code", "code_retry", "test_retry"].map((step) => checkTransition("red_again", step).legal)).toEqual([true, true, true]);
    expect(["review", "commit"].map((step) => checkTransition("red_again", step).legal)).toEqual([false, false]);
  });

  it("runs the retry and hands its failing test and task file to the coder before review", async () => {
    const unchanged = "tests/existing.test.js";
    put(unchanged, GREEN); git("add", unchanged); commitFirst();
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files: [{ path: unchanged, sha256: hash(GREEN) }] }));
    const taskFile = path.join(plans, "task.md"); fs.writeFileSync(taskFile, "MARKER_TASK_CONTENT\n");
    const deps = testerDeps();
    const tested = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD, retry: true, taskFile }, deps });
    const afterTest = await next();
    const prompts = [];
    createAgent.mockReturnValue({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); put(SRC, "export const MARKER_APP = 2;\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }) });
    const coded = await codeCommand({ task: fs.readFileSync(taskFile, "utf8"), config: cfg(), logger, flags: { card: CARD, taskFile } });
    expect(tested.ok).toBe(true);
    expect(deps.createAgent).toHaveBeenCalled();
    expect(afterTest.result.command).toBe(`kj code --card ${CARD}`);
    expect(coded.ok).toBe(true);
    expect(prompts.join("\n")).toContain(TEST);
    expect(prompts.join("\n")).toContain(unchanged);
    const round = prompts.join("\n").split("## This round's tests")[1]?.split("\n## ")[0] ?? "";
    expect(round).toContain(TEST);
    expect(round).not.toContain(unchanged);
    expect(round).toContain("already has a commit");
    expect(round).toContain("criteria");
    expect(prompts.join("\n")).toContain("MARKER_TASK_CONTENT");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
    expect((await next()).result.command).toBe("kj review --staged");
  });

  it("does not give a first-round coder the committed-round instruction", async () => {
    contract();
    const prompts = [];
    createAgent.mockReturnValue({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); put(SRC, "export const MARKER_APP = 2;\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }) });
    const coded = await codeCommand({ task: "MARKER_TASK_CONTENT", config: cfg(), logger, flags: { card: CARD } });
    expect(coded.ok).toBe(true);
    expect(prompts.join("\n")).toContain(TEST);
    expect(prompts.join("\n")).not.toContain("## This round's tests");
  });

  it("says to run an unverified red before the coder, including the JSON command", async () => {
    commitFirst(); contract("unverified");
    const plain = await next(); const json = JSON.parse((await next(true)).text);
    expect(plain.result.command).toBe(`kj code --card ${CARD}`);
    expect(plain.text).toMatch(/run.*test/i);
    expect(plain.text).toMatch(/fail/i);
    expect(plain.text.toLowerCase().indexOf("run")).toBeLessThan(plain.text.indexOf(`kj code --card ${CARD}`));
    expect(json.command).toBe(`kj code --card ${CARD}`);
  });

  it.each([["present", "code_retry"], ["earlier", "code"], ["none", "code"]])("cycle routes verified red with %s handoff to %s", async (handoff, step) => {
    commitFirst();
    const head = git("rev-parse", "HEAD").trim();
    if (handoff === "earlier") {
      put(SRC, "export const MARKER_APP = 2;\n"); git("add", SRC); git("commit", "-qm", "feat: next delivery");
    }
    contract();
    if (handoff !== "none") appendCardEvent(repo, CARD, { head, threads: [{ id: "MARKER_THREAD", side: "coder" }] });
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleTest({ config: cfg(), flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: { launch }, run: async () => ({ ok: true, red: "verified", files: [{ path: TEST }] }) });
    expect(result.ok).toBe(true);
    expect(launch.mock.calls[0]?.[0]?.command).toContain(step === "code_retry" ? "--retry" : `kj code --card ${CARD}`);
    if (step === "code") expect(launch.mock.calls[0]?.[0]?.command).not.toContain("--retry");
  });

  it("cycle sends tests passing from the start to review", async () => {
    commitFirst(); contract("green", GREEN);
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleTest({ config: cfg(), flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: { launch }, run: async () => ({ ok: true, red: "green", greenFromStart: true, files: [{ path: TEST }] }) });
    expect(result.ok).toBe(true);
    expect(launch.mock.calls[0]?.[0]?.command).toContain("kj review --staged");
  });

  it.each([true, "unjudged"])("cycle reviews verified red with passesNow %s", async (passesNow) => {
    commitFirst(); contract();
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", passesNow, files: [{ path: TEST, sha256: hash(RED) }] }));
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleTest({ config: cfg(), flags: { card: CARD, retry: true, cycle: true, base: "main" }, deps: { launch }, run: async () => ({ ok: true, red: "verified", files: [{ path: TEST }] }) });
    expect(result.ok).toBe(true);
    expect(launch.mock.calls[0]?.[0]?.command).toContain("kj review --staged");
    expect(git("diff", "--cached", "--name-only").trim().split("\n")).toContain(TEST);
  });
});

describe("HU-6279: round commit head and split commits", () => {
  it("deriveCardState uses ownCommitsSinceRound (0 by default) and keeps contracts without head at red_again", () => {
    const roundHead = git("rev-parse", "HEAD").trim();
    const withHead = { red: "verified", head: roundHead, files: [{ path: TEST }] };
    const withoutHead = { red: "verified", files: [{ path: TEST }] };
    expect(deriveCardState({ contract: withHead, changedFiles: [TEST], commitsAhead: 1 })).toBe("red_again");
    expect(deriveCardState({ contract: withHead, changedFiles: [TEST], commitsAhead: 1, ownCommitsSinceRound: 0 })).toBe("red_again");
    expect(deriveCardState({ contract: withHead, changedFiles: [TEST], commitsAhead: 1, ownCommitsSinceRound: 1 })).toBe("code_written");
    expect(deriveCardState({ contract: withoutHead, changedFiles: [TEST], commitsAhead: 1 })).toBe("red_again");
  });

  it("sends a split round's remaining test to review and commit when contract.head precedes the first commit, and red_again without head", async () => {
    const TEST2 = "tests/second.test.js";
    const roundHead = git("rev-parse", "HEAD").trim();
    put(TEST, RED); put(TEST2, RED);
    const files = [{ path: TEST, sha256: hash(RED) }, { path: TEST2, sha256: hash(RED) }];
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", head: roundHead, files }));
    put(SRC, "export const MARKER_APP = 1;\n"); git("add", SRC, TEST); git("commit", "-qm", "feat: first part");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
    expect((await next()).result.command).toBe("kj review --staged");
    git("add", TEST2);
    await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", branch: BRANCH, issues: [] });
    expect((await next()).result.command).toBe(`kj commit --card ${CARD}`);
    git("reset", "-q", "HEAD", "--", TEST2);
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files }));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_again");
  });

  it("keeps red_again after merging main into the branch and moves to code_written after an own commit", async () => {
    commitFirst();
    const roundHead = git("rev-parse", "HEAD").trim();
    put(TEST, RED);
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", head: roundHead, files: [{ path: TEST, sha256: hash(RED) }] }));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_again");
    git("checkout", "-q", "main"); put("other.js", "export const MARKER_OTHER = 1;\n"); git("add", "other.js"); git("commit", "-qm", "chore: main grows");
    git("checkout", "-q", BRANCH); git("merge", "--no-ff", "-qm", "chore: merge main", "main");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_again");
    put(SRC, "export const MARKER_APP = 2;\n"); git("add", SRC); git("commit", "-qm", "feat: own commit");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
  });

  it("testAuthorCommand records head in both the first round and retry over a committed card", async () => {
    const firstHead = git("rev-parse", "HEAD").trim();
    const first = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD }, deps: testerDeps() });
    const readHead = () => JSON.parse(fs.readFileSync(path.join(repo, `.karajan/harness/test-contract/${CARD}.json`), "utf8")).head;
    expect(first.ok).toBe(true);
    expect(readHead()).toBe(firstHead);
    put(SRC, "export const MARKER_APP = 1;\n"); put(TEST, GREEN); git("add", SRC, TEST); git("commit", "-qm", "feat: commit round");
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", head: firstHead, files: [{ path: TEST, sha256: hash(GREEN) }] }));
    const retryHead = git("rev-parse", "HEAD").trim();
    const taskFile = path.join(plans, "task.md"); fs.writeFileSync(taskFile, "MARKER_RETRY\n");
    const retried = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD, retry: true, taskFile }, deps: testerDeps() });
    expect(retried.ok).toBe(true);
    expect(readHead()).toBe(retryHead);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_again");
    expect((await next()).result.command).toBe(`kj code --card ${CARD}`);
  });

  const splitRound = (commitAll = false) => {
    const TEST2 = "tests/second.test.js";
    const roundHead = git("rev-parse", "HEAD").trim();
    put(TEST, RED); put(TEST2, RED);
    const contractPath = `.karajan/harness/test-contract/${CARD}.json`;
    put(contractPath, JSON.stringify({ card: CARD, red: "verified", head: roundHead, files: [{ path: TEST, sha256: hash(RED) }, { path: TEST2, sha256: hash(RED) }] }));
    put(SRC, "export const MARKER_APP = 1;\n"); git("add", SRC, TEST); git("commit", "-qm", "feat: first part");
    if (commitAll) { git("add", TEST2); git("commit", "-qm", "feat: second part"); }
    return { TEST2, contractPath, head: git("rev-parse", "HEAD").trim(), sha: git("rev-parse", "--short", "HEAD").trim() };
  };
  const runCycleCommit = async (sha, status) => {
    const launch = vi.fn(async () => ({ ok: true }));
    const res = await cycleCommit({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { launch, runTests: async () => ({ status }) }, run: async () => ({ sha, writtenBy: { agent: "codex", model: null } }) });
    return { res, command: launch.mock.calls[0]?.[0]?.command };
  };

  it("cycleCommit stages the remaining test and launches review when runTests gives green", async () => {
    const { TEST2, sha } = splitRound();
    const { res, command } = await runCycleCommit(sha, "green");
    expect(git("diff", "--cached", "--name-only").trim().split("\n")).toEqual([TEST2]);
    expect(res.cycle.next).toContain("kj review --staged");
    expect(command).toContain("kj review --staged");
    expect(command).not.toContain("kj pr");
  });

  it("cycleCommit launches kj code, keeps index clean, updates contract head, and returns to red_again when runTests gives verified", async () => {
    const { contractPath, head, sha } = splitRound();
    const { res, command } = await runCycleCommit(sha, "verified");
    expect(res.cycle.next).toContain(`kj code --card ${CARD}`);
    expect(command).toContain(`kj code --card ${CARD}`);
    expect(git("diff", "--cached", "--name-only").trim()).toBe("");
    expect(JSON.parse(fs.readFileSync(path.join(repo, contractPath), "utf8")).head).toBe(head);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_again");
  });

  it("cycleCommit routes to kj pr on green and kj code without changing contract when nothing is left in the tree", async () => {
    const { contractPath, sha } = splitRound(true);
    const before = fs.readFileSync(path.join(repo, contractPath), "utf8");
    const green = await runCycleCommit(sha, "green");
    expect(green.res.cycle.next).toContain(`kj pr --card ${CARD}`);
    expect(green.command).toContain(`kj pr --card ${CARD}`);
    const red = await runCycleCommit(sha, "verified");
    expect(red.res.cycle.next).toContain(`kj code --card ${CARD}`);
    expect(red.command).toContain(`kj code --card ${CARD}`);
    expect(fs.readFileSync(path.join(repo, contractPath), "utf8")).toBe(before);
  });
});
