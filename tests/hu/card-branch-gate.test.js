// HU-6251: kj test, code, commit, pr and next refuse a card on another card's branch or the base branch.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { cardEventsFile, readCardEvents } from "../../src/hu/card-events.js";
import { plansDir, savePlan } from "../../src/plan/plan-store.js";
import { cardRefInBranch, checkCardFirst } from "../../src/review/card-first.js";
import { followContractRenames } from "../../src/test/contract.js";
import { cycleCode } from "../../src/hu/card-cycle-steps.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }, { commitCommand }, { prCommand }, { nextCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/commit.js"),
  import("../../src/commands/pr.js"),
  import("../../src/commands/next.js"),
]);

let cardBranch;
beforeAll(async () => {
  ({ cardBranch } = await import("../../src/hu/card-branch.js").catch(() => ({})));
});

const [CARD_ID, OTHER_ID, CLOSED_ID] = ["HU-7", "HU-9", "HU-8"];
const [OWN_BRANCH, OTHER_BRANCH, CLOSED_BRANCH, BOTH_BRANCH] = ["feat/HU-7-own", "feat/HU-9-other", "feat/HU-8-closed", "feat/HU-7-HU-9-both"];
const [NO_CARD_BRANCH, TRACKER_BRANCH] = ["feat/no-card", "feat/LIN-123-fix"];
const TEST_PATH = "tests/feature.test.js";
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";

let tmpRoot, repo, plansRoot, cwd0, exit0, plans0, logger;
const put = (rel, text, dir = repo) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (over = {}) => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
  ...over,
});
const errorText = (res, log) => [res?.error, ...log.error.mock.calls.flat()].filter(Boolean).join("\n");
const planFile = () => join(plansDir(repo), "p-6251.json");

function makeTesterDeps() {
  const agent = { runTask: vi.fn(async () => { put(TEST_PATH, TEST_V1); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) };
  const runTestFiles = vi.fn(({ args, cwd }) => {
    const outFile = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    writeFileSync(outFile, JSON.stringify({
      testResults: [{ name: join(cwd, TEST_PATH), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }],
    }));
    return { exitCode: 1, output: "" };
  });
  return {
    agentCreate: vi.fn(() => agent),
    deps: {
      assertAgentsAvailable: vi.fn(),
      resolveRagContext: vi.fn(async () => null),
      pinnedCommands: vi.fn(async () => ({})),
      runTestFiles,
    },
  };
}

const makePrRun = () => vi.fn(async (cmd, args) => {
  if (cmd === "git" && args.includes("get-url")) return { exitCode: 0, stdout: "https://github.com/acme/app.git\n", stderr: "" };
  if (cmd === "gh" && args[0] === "repo" && args[1] === "view") return { exitCode: 0, stdout: "acme/app\n", stderr: "" };
  return { exitCode: 1, stdout: "", stderr: "unexpected call" };
});

async function captureRefusal(fn) {
  try {
    const res = await fn();
    return { threw: false, ok: res?.ok, exitCode: process.exitCode, text: errorText(res, logger) };
  } catch (err) {
    return { threw: true, ok: false, exitCode: process.exitCode, text: [err.message, errorText(null, logger)].filter(Boolean).join("\n") };
  }
}

async function runNext(json = false, base = undefined) {
  const out = [];
  const noPr = async () => { throw Object.assign(new Error("no pr"), { stderr: "no pull requests found for branch\n" }); };
  await nextCommand({ config: cfg(), flags: { card: CARD_ID, json, ...(base ? { base } : {}) }, log: (l) => out.push(l), runGh: noPr });
  return out.join("\n");
}

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, undefined];
  tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), "kj-card-branch-")));
  [repo, plansRoot] = [join(tmpRoot, "repo"), join(tmpRoot, "plans")];
  mkdirSync(repo, { recursive: true });
  process.env.KJ_PLANS_DIR = plansRoot;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  createAgent.mockReturnValue({
    runTask: vi.fn(async () => { put("src/coder-out.js", "export const MARKER_CODER = 1;\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }),
  });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", OTHER_BRANCH);
  put("src/other.js", "export const MARKER_OTHER = 1;\n");
  git("add", "src/other.js");
  git("commit", "-qm", "feat: other card work");
  git("checkout", "-q", "main");
  process.chdir(repo);
  await savePlan(repo, {
    planId: "p-6251",
    version: 2,
    hus: [
      { id: "hu_7", short_id: CARD_ID, title: "MARKER_CARD_7", status: "pending", acceptance_criteria: ["Given MARKER_AC_7"] },
      { id: "hu_9", short_id: OTHER_ID, title: "MARKER_CARD_9", status: "running", acceptance_criteria: ["Given MARKER_AC_9"] },
      { id: "hu_8", short_id: CLOSED_ID, title: "MARKER_CARD_8", status: "done", acceptance_criteria: ["Given MARKER_AC_8"] },
    ],
  });
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("cardBranch (src/hu/card-branch.js)", () => {
  it("returns the card reference named by a lowercased branch, with whole-token matches", () => {
    const card = { short_id: "HU-7", id: "HU-20261228-7", external_ref: "KJC-BUG-0007 · acme/app#187" };
    expect(cardRefInBranch(card, "feat/hu-7-own")).toBe("HU-7");
    expect(cardRefInBranch(card, "feat/hu-20261228-7-own")).toBe("HU-20261228-7");
    expect(cardRefInBranch(card, "fix/kjc-bug-0007-own")).toBe("KJC-BUG-0007");
    expect(cardRefInBranch(card, "fix/gh-187-own")).toBe("acme/app#187");
    expect(cardRefInBranch(card, "feat/187-x")).toBe("acme/app#187");
    expect(cardRefInBranch(card, "feat/hu-70-x")).toBeNull();
    expect(cardRefInBranch(card, "feat/1870-x")).toBeNull();
  });

  it("honors an explicit base while still refusing main", async () => {
    git("checkout", "-qb", "trunk");
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg(), base: "trunk" })).toMatchObject({ branch: "trunk", owner: null, wayOn: `kj hu start ${CARD_ID}` });
    git("checkout", "-q", "main");
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg(), base: "trunk" })).toMatchObject({ branch: "main", owner: null });
  });

  it.each([["chore/release-", {}], ["maintenance/", { method_gates: { card_first_exempt_branches: ["maintenance/"] } }]])("still detects a live owner under exempt prefix %s", async (prefix, overrides) => {
    const config = cfg(overrides);
    const branch = `${prefix}${OTHER_ID}`;
    git("checkout", "-qb", branch);
    expect(await checkCardFirst({ config, projectDir: repo, branch })).toMatchObject({ mode: "exempt" });
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config })).toMatchObject({ branch, owner: OTHER_ID });
    const empty = `${prefix}no-card`;
    git("checkout", "-qb", empty);
    expect(await checkCardFirst({ config, projectDir: repo, branch: empty })).toMatchObject({ mode: "exempt" });
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config })).toBeNull();
  });

  it.each([["acme/app#187", "feat/187-own"], ["KJC-BUG-0007", "fix/KJC-BUG-0007-own"]])("finds the card's branch by external reference %s", async (external_ref, branch) => {
    await savePlan(repo, { planId: "p-6251", version: 2, hus: [
      { id: "hu_7", short_id: CARD_ID, external_ref, status: "running" },
      { id: "hu_9", short_id: OTHER_ID, status: "running" },
    ] });
    git("branch", branch, "main");
    git("checkout", "-q", OTHER_BRANCH);
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toMatchObject({ owner: OTHER_ID, wayOn: `git switch ${branch}` });
    git("checkout", "-q", branch);
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toBeNull();
  });

  it("recognizes the canonical and short ids as the same card on either branch", async () => {
    const canonical = "HU-20261228-7";
    await savePlan(repo, { planId: "p-6251", version: 2, hus: [
      { id: canonical, short_id: CARD_ID, title: "MARKER_CARD_7", status: "running", acceptance_criteria: ["Given MARKER_AC_7"] },
    ] });
    git("checkout", "-qb", OWN_BRANCH);
    expect(await cardBranch({ projectDir: repo, cardId: canonical, config: cfg() })).toBeNull();
    git("checkout", "-qb", `feat/${canonical}-own`);
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toBeNull();
  });

  it("returns null on own branch, no-card, other-tracker, closed card, detached HEAD, and multi-card branch", async () => {
    expect(cardBranch).toEqual(expect.any(Function));
    for (const b of ["feat/hu-7-lower", NO_CARD_BRANCH, TRACKER_BRANCH, CLOSED_BRANCH]) {
      git("checkout", "-qb", b);
      expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toBeNull();
    }
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg({ state_backend: "external" }) })).toBeNull();
    git("checkout", "--detach", "-q");
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toBeNull();
    git("checkout", "-qb", BOTH_BRANCH);
    expect(await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).toBeNull();
    expect(await cardBranch({ projectDir: repo, cardId: OTHER_ID, config: cfg() })).toBeNull();
  });

  it("refuses another live card's branch and the base branch (main or configured base_branch)", async () => {
    expect(cardBranch).toEqual(expect.any(Function));
    git("checkout", "-q", OTHER_BRANCH);
    const onOther = await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() });
    expect(onOther).toMatchObject({ branch: OTHER_BRANCH, owner: OTHER_ID, wayOn: `kj hu start ${CARD_ID}` });
    expect(onOther.reason).toContain(OTHER_BRANCH);
    expect(onOther.reason).toContain(OTHER_ID);
    expect(onOther.reason).toContain(`kj hu start ${CARD_ID}`);

    git("checkout", "-q", "main");
    const onMain = await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() });
    expect(onMain).toMatchObject({ branch: "main", owner: null, wayOn: `kj hu start ${CARD_ID}` });
    expect(onMain.reason).toMatch(/base branch/i);
    expect(onMain.reason).toContain("main");

    git("checkout", "-qb", "trunk");
    const onTrunk = await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg({ base_branch: "trunk" }) });
    expect(onTrunk).toMatchObject({ branch: "trunk", owner: null, wayOn: `kj hu start ${CARD_ID}` });
    expect(onTrunk.reason).toMatch(/base branch/i);
    expect(onTrunk.reason).toContain("trunk");
  });

  it("sets wayOn to git switch <branch>, the lane folder in another worktree, or kj hu start <id>", async () => {
    expect(cardBranch).toEqual(expect.any(Function));
    git("checkout", "-q", OTHER_BRANCH);
    git("branch", "feat/HU-70-unrelated", "main");
    expect((await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).wayOn).toBe(`kj hu start ${CARD_ID}`);

    git("branch", OWN_BRANCH, "main");
    expect((await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() })).wayOn).toBe(`git switch ${OWN_BRANCH}`);

    const laneDir = join(tmpRoot, "lane-hu-7");
    git("worktree", "add", "-q", laneDir, OWN_BRANCH);
    const inLane = await cardBranch({ projectDir: repo, cardId: CARD_ID, config: cfg() });
    expect(inLane.wayOn).toContain(laneDir);
    expect(inLane.wayOn).not.toContain("git switch");
    expect(inLane.reason).toContain(laneDir);
  });
});

describe("kj test, code, commit and pr --card refuse on another card's branch and the base branch", () => {
  it.each([[OTHER_BRANCH, false], [OTHER_BRANCH, true], ["main", false], ["main", true]])("retry on %s with task file %s refuses before following a contract rename", async (branch, withTaskFile) => {
    put(TEST_PATH, TEST_V1);
    git("add", TEST_PATH);
    git("commit", "-qm", "test: original contract file");
    const original = git("rev-parse", "HEAD").trim();
    if (branch !== "main") {
      git("checkout", "-q", branch);
      git("cherry-pick", original);
    }
    const renamed = "tests/renamed.test.js";
    git("mv", TEST_PATH, renamed);
    git("commit", "-qm", "test: rename contract file");
    const contractPath = `.karajan/harness/test-contract/${CARD_ID}.json`;
    const contract = JSON.stringify({ card: CARD_ID, red: "unverified", files: [{ path: TEST_PATH, sha256: createHash("sha256").update(TEST_V1).digest("hex") }] });
    put(contractPath, contract);
    expect(followContractRenames(repo, CARD_ID, { logger })).toEqual([{ from: TEST_PATH, to: renamed }]);
    expect(JSON.parse(readFileSync(join(repo, contractPath), "utf8")).files[0].path).toBe(renamed);
    put(contractPath, contract);
    if (withTaskFile) put(".karajan/retry-note.txt", "MARKER_RETRY_NOTE\n");
    const status = git("status", "--porcelain");
    const tester = makeTesterDeps();
    const out = await captureRefusal(() => testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, retry: true, ...(withTaskFile ? { taskFile: join(repo, ".karajan/retry-note.txt") } : {}) }, deps: { ...tester.deps, createAgent: tester.agentCreate } }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain(branch);
    expect(readFileSync(join(repo, contractPath), "utf8")).toBe(contract);
    expect(tester.agentCreate).not.toHaveBeenCalled();
    expect(createAgent).not.toHaveBeenCalled();
    expect(git("status", "--porcelain")).toBe(status);
  });

  it.each(["code", "test", "next"])("%s refuses the explicit base branch trunk", async (cmd) => {
    git("checkout", "-qb", "trunk");
    const tester = makeTesterDeps();
    const flags = { card: CARD_ID, base: "trunk" };
    const runners = {
      code: () => codeCommand({ task: null, config: cfg(), logger, flags }),
      test: () => testAuthorCommand({ config: cfg(), logger, flags, deps: { ...tester.deps, createAgent: tester.agentCreate } }),
      next: async () => ({ ok: false, error: await runNext(false, "trunk") }),
    };
    const out = await captureRefusal(runners[cmd]);
    expect(out.ok).toBe(false);
    expect(out.text).toContain("trunk");
    expect(out.text).toMatch(/base branch/i);
    expect(out.text).toContain(`kj hu start ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
    expect(tester.agentCreate).not.toHaveBeenCalled();
  });

  const cases = [
    ["test", "other", OTHER_BRANCH, OTHER_ID],
    ["test", "base", "main", null],
    ["code", "other", OTHER_BRANCH, OTHER_ID],
    ["code", "base", "main", null],
    ["commit", "other", OTHER_BRANCH, OTHER_ID],
    ["commit", "base", "main", null],
    ["pr", "other", OTHER_BRANCH, OTHER_ID],
    ["pr", "base", "main", null],
  ];

  it.each(cases)("%s refuses on %s branch (%s) before any agent/role and writes nothing", async (cmd, _kind, branch, owner) => {
    git("checkout", "-q", branch);
    const planBefore = readFileSync(planFile(), "utf8");
    const [headBefore, statusBefore] = [git("rev-parse", "HEAD"), git("status", "--porcelain")];
    const tester = makeTesterDeps();
    const runRole = vi.fn(async () => ({ output: "{}", provider: "claude", model: "MARKER" }));
    const runners = {
      test: () => testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID }, deps: { ...tester.deps, createAgent: tester.agentCreate } }),
      code: () => codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID } }),
      commit: () => commitCommand({ config: cfg(), flags: { card: CARD_ID }, deps: { runRole } }),
      pr: () => prCommand({ config: cfg(), flags: { card: CARD_ID }, deps: { run: makePrRun(), runRole } }),
    };

    const out = await captureRefusal(runners[cmd]);
    expect(out.ok).toBe(false);
    if (!out.threw) expect(out.exitCode).toBe(1);
    expect(out.text).toContain(branch);
    if (owner) expect(out.text).toContain(owner); else expect(out.text).toMatch(/base branch/i);
    expect(out.text).toContain(`kj hu start ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
    expect(tester.agentCreate).not.toHaveBeenCalled();
    expect(runRole).not.toHaveBeenCalled();
    expect(readFileSync(planFile(), "utf8")).toBe(planBefore);
    expect(existsSync(cardEventsFile(repo, CARD_ID))).toBe(false);
    expect(git("rev-parse", "HEAD")).toBe(headBefore);
    expect(git("status", "--porcelain")).toBe(statusBefore);
  });
});

describe("kj next --card, uncarded kj code, allowed branches and card-cycle", () => {
  it("cycleCode refuses an external card on a live HU card's branch before calling the coder", async () => {
    git("checkout", "-q", OTHER_BRANCH);
    const run = vi.fn(async () => ({ ok: true }));
    const result = await cycleCode({ config: cfg(), flags: { card: "ABC-123" }, run });
    expect(run).not.toHaveBeenCalled();
    expect(result.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(result.cycle.reason).toContain(OTHER_BRANCH);
    expect(result.cycle.reason.replaceAll(OTHER_BRANCH, "")).toContain(OTHER_ID);
  });

  it("kj next --card refuses on another card's and base branch with text and --json, and sets foreign_branch null on own branch", async () => {
    for (const [branch, owner] of [[OTHER_BRANCH, OTHER_ID], ["main", null]]) {
      git("checkout", "-q", branch);
      const planBefore = readFileSync(planFile(), "utf8");
      const text = await runNext(false);
      expect(text).toContain(branch);
      if (owner) expect(text).toContain(owner); else expect(text).toMatch(/base branch/i);
      expect(text).toContain(`kj hu start ${CARD_ID}`);
      expect(text).not.toMatch(/committed|HU-7:\s*new/i);

      const json = JSON.parse(await runNext(true));
      expect(json.state).toBeNull();
      expect(json.command).toBeNull();
      expect(json.foreign_branch).toEqual({ branch, owner, way_on: `kj hu start ${CARD_ID}` });
      expect(readFileSync(planFile(), "utf8")).toBe(planBefore);
      expect(existsSync(cardEventsFile(repo, CARD_ID))).toBe(false);
    }

    git("checkout", "-qb", OWN_BRANCH, "main");
    const ownJson = JSON.parse(await runNext(true));
    expect(ownJson.foreign_branch).toBeNull();
    expect(ownJson.state).toBe("new");
    expect(ownJson.command).toBe(`kj test --card ${CARD_ID}`);
  });

  it("allows commands on multi-card, no-card, other-tracker and detached HEAD without branch refusal", async () => {
    for (const prep of [
      () => git("checkout", "-qb", BOTH_BRANCH, "main"),
      () => git("checkout", "-qb", NO_CARD_BRANCH, "main"),
      () => git("checkout", "-qb", TRACKER_BRANCH, "main"),
      () => git("checkout", "--detach", "-q", "main"),
    ]) {
      prep();
      expect(JSON.parse(await runNext(true)).foreign_branch).toBeNull();
    }
    const tester = makeTesterDeps();
    expect(await testAuthorCommand({ config: cfg(), logger, flags: { card: OTHER_ID }, deps: { ...tester.deps, createAgent: tester.agentCreate } })).toMatchObject({ ok: true, card: OTHER_ID });
    git("clean", "-fdq");
    git("checkout", "-q", BOTH_BRANCH);
    expect(await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID }, deps: { ...tester.deps, createAgent: tester.agentCreate } })).toMatchObject({ ok: true, card: CARD_ID });
  });

  it("kj code with a task and no --card runs on any branch as today", async () => {
    git("checkout", "-q", OTHER_BRANCH);
    expect(await codeCommand({ task: "MARKER_TASK_NO_CARD", config: cfg(), logger })).toMatchObject({ ok: true });
    expect(createAgent).toHaveBeenCalledTimes(1);
  });

  it("stops kj test --cycle and kj code --cycle on foreign branch via cardBranch (built on checkCardFirst), launching nothing", async () => {
    const tester = makeTesterDeps();
    const launch = vi.fn(async () => ({ ok: true }));
    git("checkout", "-q", OTHER_BRANCH);
    const resTest = await testAuthorCommand({ config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { ...tester.deps, createAgent: tester.agentCreate, launch } });
    expect(resTest.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(resTest.cycle.reason).toContain(OTHER_BRANCH);
    expect(resTest.cycle.reason).toContain(OTHER_ID);
    expect(resTest.cycle.reason).toContain(`kj hu start ${CARD_ID}`);
    expect(readCardEvents(repo, CARD_ID).at(-1)).toMatchObject({ stop: "anomaly", reason: expect.stringContaining(`kj hu start ${CARD_ID}`) });
    expect(tester.agentCreate).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();

    const resCode = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    expect(resCode.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(resCode.cycle.reason).toContain(OTHER_BRANCH);
    expect(resCode.cycle.reason).toContain(`kj hu start ${CARD_ID}`);
    expect(createAgent).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();

    git("checkout", "-qb", NO_CARD_BRANCH, "main");
    const resNoCard = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
    expect(resNoCard.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(resNoCard.cycle.reason).toContain(NO_CARD_BRANCH);
    expect(resNoCard.cycle.reason).toContain(CARD_ID);

    const stepsSrc = readFileSync(new URL("../../src/hu/card-cycle-steps.js", import.meta.url), "utf8");
    const branchSrc = readFileSync(new URL("../../src/hu/card-branch.js", import.meta.url), "utf8");
    expect(stepsSrc).toContain("cardBranch");
    expect(branchSrc).toContain("checkCardFirst");
  });
});
