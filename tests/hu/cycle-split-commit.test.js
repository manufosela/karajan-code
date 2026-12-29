// HU-6259: the card cycle splits an oversized staged diff in whole files, reviews and commits each part, then launches kj pr.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...args) => reviewMock(...args) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { codeCommand }, { commitCommand }, { reviewGateCommand }, { testAuthorCommand }, { unstageByName, waitingPaths }, { cycleCommit }, { readCardEvents }, { savePlan }, { saveVerdict }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/code.js"),
  import("../../src/commands/commit.js"),
  import("../../src/commands/review-gate.js"),
  import("../../src/commands/test-author.js"),
  import("../../src/hu/card-cycle.js"),
  import("../../src/hu/card-cycle-steps.js"),
  import("../../src/hu/card-events.js"),
  import("../../src/plan/plan-store.js"),
  import("../../src/review/verdict-store.js"),
]);

const CARD = "HU-6259";
const BRANCH = `feat/${CARD}-cycle-split`;
const WORKFLOW = "name: budget\non: pull_request\njobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - name: budget\n        run: node kj.js pr-size --limit 200\n";
const lines = (n, tag = "LINE") => `${Array.from({ length: n }, (_, i) => `// MARKER_${tag}_${i}`).join("\n")}\n`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const work4 = () => ({ "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") });
let repo, plansDir, priorPlans, priorExit, cwdBefore;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const cfg = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" } } });
const roleFn = () => vi.fn(async () => ({ output: JSON.stringify({ header: "feat: MARKER_HEADER", body: "" }), provider: "codex", model: "MARKER_COMMITER" }));
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const stagedNames = () => git("diff", "--cached", "--name-only", "--no-renames").split("\n").filter(Boolean).toSorted();
const lastEvent = () => readCardEvents(repo, CARD).at(-1);
const launchedCmd = (launch) => launch.mock.calls.at(-1)?.[0]?.command ?? null;

function stageAll(files) {
  for (const [file, content] of Object.entries(files)) put(file, content);
  git("add", "--", ...Object.keys(files));
  seedRagLedger(repo, Object.keys(files));
}

function workOf(paths) {
  return Object.fromEntries(paths.map((p) => {
    const dirty = git("status", "--porcelain", "--", p).trim();
    if (dirty) return [p, existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8") : null];
    const sha = git("log", "-1", "--format=%H", "main..HEAD", "--", p).trim();
    return [p, sha ? git("show", `${sha}:${p}`) : readFileSync(join(repo, p), "utf8")];
  }));
}

const runReview = (launch) => reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch } });
const runCommit = (launch, runTests) => commitCommand({ config: cfg(), logger, flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch, ...(runTests ? { runTests } : {}) } });

beforeEach(async () => {
  vi.clearAllMocks();
  [cwdBefore, priorPlans, priorExit, process.exitCode] = [process.cwd(), process.env.KJ_PLANS_DIR, process.exitCode, 0];
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-6259-")));
  plansDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-6259-plans-")));
  process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("src/seed.js", "export const seed = 0;\n");
  put(".github/workflows/shrink-budget.yml", WORKFLOW);
  git("add", ".gitignore", "src/seed.js", ".github/workflows/shrink-budget.yml");
  git("commit", "-qm", "chore: init");
  git("checkout", "-qb", BRANCH);
  await savePlan(repo, { planId: "plan-6259", version: 2, hus: [{ id: "hu_6259", short_id: CARD, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  process.chdir(repo);
  reviewMock.mockReset().mockImplementation(async ({ diff, projectDir }) => saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "codex", branch: BRANCH, issues: [] }));
  for (const m of ["log", "warn", "error"]) vi.spyOn(console, m).mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwdBefore);
  process.exitCode = priorExit;
  if (priorPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = priorPlans;
  rmSync(repo, { recursive: true, force: true });
  rmSync(plansDir, { recursive: true, force: true });
});

describe("HU-6259: card cycle splits oversized commits in whole files", () => {
  it("cycleReview splits a 4-file 270-line refusal, leaves the rest in the tree, launches review, and names waiting files on the event", async () => {
    const work = { "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") };
    stageAll(work);
    const launch = mkLaunch();
    await runReview(launch);
    const ev = lastEvent();
    expect(reviewMock).not.toHaveBeenCalled();
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(work["src/b.js"]);
    expect(readFileSync(join(repo, "tests/b.test.js"), "utf8")).toBe(work["tests/b.test.js"]);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launchedCmd(launch)).toBe("kj review --staged --cycle");
    expect(ev.stop).toBeUndefined();
    expect(ev.next).toBe("kj review --staged --cycle");
    expect(JSON.stringify(ev)).toContain("src/b.js");
    expect(JSON.stringify(ev)).toContain("tests/b.test.js");
    expect(workOf(Object.keys(work))).toEqual(work);
  });

  it("cycleCommit after part 1 with green tests stages all waiting files and launches review, then kj pr when none wait", async () => {
    const contractTest = "// MARKER_CONTRACT_PASS\n";
    put("tests/contract.test.js", contractTest);
    git("add", "tests/contract.test.js");
    git("commit", "-qm", "test: recorded contract");
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files: [{ path: "tests/contract.test.js", sha256: sha256(contractTest) }] }));
    const work = { "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") };
    stageAll(work);
    const [lSplit, lRev1, lCom1, lRev2, lCom2] = Array.from({ length: 5 }, mkLaunch);
    const runTests = vi.fn(async () => ({ status: "green" }));
    await runReview(lSplit);
    await runReview(lRev1);
    await runCommit(lCom1, runTests);
    expect(runTests).toHaveBeenCalledTimes(1);
    expect(stagedNames()).toEqual(["src/b.js", "tests/b.test.js"]);
    expect(launchedCmd(lCom1)).toBe("kj review --staged --cycle");
    expect(launchedCmd(lCom1)).not.toContain("kj pr");
    expect(launchedCmd(lCom1)).not.toContain("kj code");
    expect(workOf(Object.keys(work))).toEqual(work);
    await runReview(lRev2);
    await runCommit(lCom2, runTests);
    expect(launchedCmd(lCom2)).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(workOf(Object.keys(work))).toEqual(work);
  });

  it("splits the rest again when over the limit until all three parts are committed and preserves every line after each hop", async () => {
    const work = {
      "src/a.js": lines(120, "A"), "tests/a.test.js": lines(10, "TA"),
      "src/b.js": lines(120, "B"), "tests/b.test.js": lines(10, "TB"),
      "src/c.js": lines(120, "C"), "tests/c.test.js": lines(10, "TC"),
    };
    const keys = Object.keys(work);
    stageAll(work);
    const launch = mkLaunch();
    await runReview(launch);
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(workOf(keys)).toEqual(work);
    await runReview(launch);
    await runCommit(launch);
    expect(stagedNames()).toEqual(["src/b.js", "src/c.js", "tests/b.test.js", "tests/c.test.js"]);
    expect(launchedCmd(launch)).toBe("kj review --staged --cycle");
    expect(workOf(keys)).toEqual(work);
    await runReview(launch);
    expect(stagedNames()).toEqual(["src/b.js", "tests/b.test.js"]);
    expect(launchedCmd(launch)).toBe("kj review --staged --cycle");
    expect(workOf(keys)).toEqual(work);
    await runReview(launch);
    await runCommit(launch);
    expect(stagedNames()).toEqual(["src/c.js", "tests/c.test.js"]);
    expect(launchedCmd(launch)).toBe("kj review --staged --cycle");
    expect(workOf(keys)).toEqual(work);
    await runReview(launch);
    await runCommit(launch);
    expect(launchedCmd(launch)).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(git("rev-list", "--count", "main..HEAD").trim()).toBe("3");
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(workOf(keys)).toEqual(work);
  });

  it("stops when a single file is over the limit by itself, names the file and size, and leaves the index untouched", async () => {
    const work = { "src/huge.js": lines(215, "HUGE"), "src/small.js": lines(20, "SMALL") };
    stageAll(work);
    const launch = mkLaunch();
    await runReview(launch);
    const ev = lastEvent();
    expect(launch).not.toHaveBeenCalled();
    expect(stagedNames()).toEqual(["src/huge.js", "src/small.js"]);
    expect(["anomaly", "human"]).toContain(ev.stop);
    expect(ev.next).toBeNull();
    expect(ev.reason).toContain("src/huge.js");
    expect(ev.reason).toContain("215");
    expect(ev.reason).toMatch(/by itself|split/i);
    expect(workOf(Object.keys(work))).toEqual(work);
  });

  it("stops before touching the index when a staged file also has unstaged changes and names it", async () => {
    const work = { "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") };
    stageAll(work);
    const bWorking = `${work["src/b.js"]}// MARKER_UNSTAGED\n`;
    put("src/b.js", bWorking);
    const indexBefore = git("diff", "--cached");
    const launch = mkLaunch();
    await runReview(launch);
    const ev = lastEvent();
    expect(launch).not.toHaveBeenCalled();
    expect(git("diff", "--cached")).toBe(indexBefore);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(bWorking);
    expect(["anomaly", "human"]).toContain(ev.stop);
    expect(ev.next).toBeNull();
    expect(ev.reason).toContain("src/b.js");
    expect(ev.reason).toMatch(/unstaged|working|differ|not staged/i);
  });

  it("sends a rejected part to kj code --retry with the rest in the tree, then stages the fix with everything and splits again", async () => {
    const work = { "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") };
    const fixedA = `${lines(149, "A")}// MARKER_FIXED_A\n`;
    stageAll(work);
    const [lSplit, lRej, lCode, lResplit] = Array.from({ length: 4 }, mkLaunch);
    await runReview(lSplit);
    reviewMock.mockImplementationOnce(async ({ diff, projectDir }) => saveVerdict(projectDir, diff, {
      verdict: "rejected", reviewer: "codex", branch: BRANCH,
      issues: [{ id: "C-1", severity: "high", category: "correctness", file: "src/a.js", line: 1, description: "MARKER_FIX_PART1" }],
    }));
    await runReview(lRej);
    expect(launchedCmd(lRej)).toBe(`kj code --card ${CARD} --brief --retry --cycle`);
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(work["src/b.js"]);
    expect(readFileSync(join(repo, "tests/b.test.js"), "utf8")).toBe(work["tests/b.test.js"]);
    createAgent.mockImplementationOnce(() => ({ runTask: vi.fn(async () => { put("src/a.js", fixedA); return { ok: true, exitCode: 0, output: "MARKER_DONE", provider: "claude" }; }) }));
    await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD, brief: true, retry: true, cycle: true }, deps: { launch: lCode } });
    expect(launchedCmd(lCode)).toBe("kj review --staged --cycle");
    expect(stagedNames()).toEqual(["src/a.js", "src/b.js", "tests/a.test.js", "tests/b.test.js"]);
    await runReview(lResplit);
    expect(launchedCmd(lResplit)).toBe("kj review --staged --cycle");
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(workOf(Object.keys(work))).toEqual({ ...work, "src/a.js": fixedA });
  });

  it("moves both paths of a waiting rename out of the index and brings both back", async () => {
    const oldBody = lines(120, "OLD");
    put("src/old.js", oldBody);
    git("add", "src/old.js");
    git("commit", "-qm", "chore: seed old");
    git("mv", "src/old.js", "src/z-new.js");
    const newBody = `${oldBody}${lines(60, "NEW")}`;
    const aBody = lines(160, "A");
    put("src/z-new.js", newBody);
    put("src/a.js", aBody);
    git("add", "--", "src/a.js", "src/z-new.js");
    seedRagLedger(repo, ["src/a.js", "src/z-new.js"]);
    const launch = mkLaunch();
    await runReview(launch);
    expect(stagedNames()).toEqual(["src/a.js"]);
    await runReview(launch);
    await runCommit(launch);
    expect(stagedNames()).toEqual(["src/old.js", "src/z-new.js"]);
    expect(git("diff", "--cached", "--name-status", "-M").trim()).toMatch(/^R\d*\tsrc\/old\.js\tsrc\/z-new\.js$/);
  });

  it("walks a whole card from refused review to kj pr with two commits and a clean tree", async () => {
    const work = { "src/a.js": lines(150, "A"), "tests/a.test.js": lines(20, "TA"), "src/b.js": lines(120, "B"), "tests/b.test.js": lines(20, "TB") };
    stageAll(work);
    const launched = [];
    const launch = vi.fn(async (spec) => { launched.push(spec.command); return { ok: true }; });
    let next = "kj review --staged --cycle";
    for (let i = 0; i < 8 && next; i += 1) {
      const before = launched.length;
      if (next.startsWith("kj review")) await runReview(launch);
      else if (next.startsWith("kj commit")) await runCommit(launch);
      else break;
      next = launched.length > before ? launched.at(-1) : null;
    }
    expect(launched).toHaveLength(5);
    expect(launched[0]).toBe("kj review --staged --cycle");
    expect(launched[1]).toMatch(new RegExp(`^kj commit --card ${CARD} --cycle`));
    expect(launched[2]).toBe("kj review --staged --cycle");
    expect(launched[3]).toMatch(new RegExp(`^kj commit --card ${CARD} --cycle`));
    expect(launched[4]).toMatch(new RegExp(`^kj pr --card ${CARD} --cycle`));
    expect(reviewMock).toHaveBeenCalledTimes(2);
    expect(git("rev-list", "--count", "main..HEAD").trim()).toBe("2");
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(workOf(Object.keys(work))).toEqual(work);
  });

  it("retries a contract-only finding on part 1, re-stages waiting files for review and re-split, while non-waiting unstaged code still stops", async () => {
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    git("add", "package.json");
    git("commit", "-qm", "chore: pkg");
    const work = work4();
    const [fixedA, fixedA2] = [`${lines(19, "TA")}// MARKER_TA_1\n`, `${lines(19, "TA")}// MARKER_TA_2\n`];
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files: [{ path: "tests/a.test.js", sha256: sha256(work["tests/a.test.js"]) }] }));
    stageAll(work);
    const [lSplit, lRej, lTest, lResplit, lRej2, lStop] = Array.from({ length: 6 }, mkLaunch);
    const rejectTest = (id, description) => async ({ diff, projectDir }) => saveVerdict(projectDir, diff, {
      verdict: "rejected", reviewer: "codex", branch: BRANCH, unanchored: [],
      issues: [{ id, severity: "high", category: "tests", file: "tests/a.test.js", line: 1, description }],
    });
    const retryTest = (body, launch) => {
      createAgent.mockImplementationOnce(() => ({ runTask: vi.fn(async () => { put("tests/a.test.js", body); return { ok: true, exitCode: 0, output: "MARKER_DONE", provider: "gemini" }; }) }));
      const runTestFiles = vi.fn(({ args, cwd }) => {
        const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
        writeFileSync(out, JSON.stringify({ testResults: [{ name: join(realpathSync(cwd), "tests/a.test.js"), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: MARKER_RED"] }] }] }));
        return { exitCode: 1, output: "" };
      });
      return testAuthorCommand({
        config: { ...cfg(), roles: { ...cfg().roles, solomon: { provider: "gemini", model: "gemini-3-pro" } } },
        logger, flags: { card: CARD, retry: true, cycle: true, base: "main" },
        deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent, runTestFiles, launch },
      });
    };
    await runReview(lSplit);
    expect(waitingPaths(repo, CARD)).toEqual(["src/b.js", "tests/b.test.js"]);
    reviewMock.mockImplementationOnce(rejectTest("T-1", "MARKER_FIX_TA1"));
    await runReview(lRej);
    expect(launchedCmd(lRej)).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    await retryTest(fixedA, lTest);
    expect(lastEvent().reason).toBeUndefined();
    expect(lastEvent().stop).toBeUndefined();
    expect(launchedCmd(lTest)).toBe("kj review --staged --cycle");
    expect(stagedNames()).toEqual(["src/a.js", "src/b.js", "tests/a.test.js", "tests/b.test.js"]);
    await runReview(lResplit);
    expect(lastEvent().stop).toBeUndefined();
    expect(launchedCmd(lResplit)).toBe("kj review --staged --cycle");
    expect(stagedNames()).toEqual(["src/a.js", "tests/a.test.js"]);
    expect(workOf(Object.keys(work))).toEqual({ ...work, "tests/a.test.js": fixedA });
    reviewMock.mockImplementationOnce(rejectTest("T-2", "MARKER_FIX_TA2"));
    await runReview(lRej2);
    put("src/other.js", lines(5, "OTHER"));
    await retryTest(fixedA2, lStop);
    expect(lStop).not.toHaveBeenCalled();
    expect(lastEvent().stop).toBe("anomaly");
    expect(lastEvent().reason).toContain("src/other.js");
  });

  it("leaves nothing waiting after both split parts are committed so a later unstaged edit on a formerly waiting path is not staged", async () => {
    const work = work4();
    stageAll(work);
    const [lSplit, lRev1, lCom1, lRev2, lCom2, lRev3, lCom3] = Array.from({ length: 7 }, mkLaunch);
    await runReview(lSplit);
    await runReview(lRev1);
    await runCommit(lCom1);
    await runReview(lRev2);
    await runCommit(lCom2);
    const bEdit = `${work["src/b.js"]}// MARKER_LATER_B\n`;
    put("src/b.js", bEdit);
    git("add", "src/b.js");
    unstageByName(repo, ["src/b.js"]);
    expect(stagedNames()).toEqual([]);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(bEdit);
    stageAll({ "src/d.js": lines(10, "D") });
    await runReview(lRev3);
    await cycleCommit({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { launch: lCom3, runTests: async () => ({ status: "green" }) }, run: async () => {
      git("commit", "-qm", "feat: d");
      return { sha: git("rev-parse", "--short", "HEAD").trim(), writtenBy: { agent: "codex", model: "MARKER_COMMITER" } };
    } });
    expect(stagedNames()).toEqual([]);
    expect(waitingPaths(repo, CARD)).toEqual([]);
    expect(launchedCmd(lCom3)).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(launchedCmd(lCom3)).not.toContain("kj review");
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(bEdit);
  });
});
