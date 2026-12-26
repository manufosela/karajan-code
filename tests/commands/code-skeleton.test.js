// HU-6134: kj code --card <id> --skeleton runs the coder on the skeleton task (declarations the
// tester's files use, zero-value bodies, no logic, never touching the tester's files), re-runs the
// tester's files, and records the verified red plus the skeleton files only when every one builds
// and fails on its assertions. A recorded skeleton file that is unchanged is not code; a changed one is.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async (args) => args) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { buildCoderPrompt }, { resolveCardContext }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/prompts/coder.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/commands/code.js"),
]);
const { readContract, contractFile } = await import("../../src/test/contract.js");
const { cardState } = await import("../../src/hu/card-flow.js");
const { nextCommand } = await import("../../src/commands/next.js");
const { skeletonBaseline, skeletonTask, verifySkeleton } = await import("../../src/commands/code-skeleton.js");

const CARD_ID = "HU-6134";
const BRANCH = "feat/HU-6134-skeleton";
const TEST_PATH = "tests/feature.test.js";
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(false).toBe(true); });\n";
const SKELETON_PATH = "src/skeleton.js";
const SKELETON_BODY = "export const MARKER_SKELETON = null;\n";
const NO_PR = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

const card = {
  huId: CARD_ID,
  title: "MARKER_CARD_TITLE",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC_1" }],
  external: false,
  tier: "trivial",
  coderModel: null,
};

let repo, logger, exitBefore;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const makeConfig = () => ({
  projectDir: repo,
  coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});
const writeContract = (red, body = TEST_BODY) => {
  put(TEST_PATH, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" },
    ranBy: "agy",
    files: [{ path: TEST_PATH, sha256: sha(body) }],
    red,
    at: "2026-12-26T00:00:00.000Z",
  }));
};
const skeletonDeps = (status) => ({ runTests: vi.fn(async () => ({ status })) });
const runSkeleton = (status) => codeCommand({ task: "MARKER_TASK_SKELETON", config: makeConfig(), logger, flags: { card: CARD_ID, skeleton: true }, deps: skeletonDeps(status) });
const next = () => nextCommand({ config: { projectDir: repo }, flags: { card: CARD_ID, base: "main" }, log: () => {}, runGh: NO_PR });

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  vi.clearAllMocks();
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-code-skeleton-")));
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  resolveCardContext.mockResolvedValue(card);
  createAgent.mockReturnValue({
    runTask: vi.fn(async () => { put(SKELETON_PATH, SKELETON_BODY); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }),
  });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj code --card --skeleton tasks the coder (HU-6134 AC2)", () => {
  it("tells it to write only declarations the tester's files use, with zero-value bodies and no logic, never touching them", async () => {
    writeContract("unverified");
    const result = await runSkeleton("verified");
    expect(result.ok).toBe(true);
    expect(createAgent).toHaveBeenCalledTimes(1);
    const prompt = JSON.stringify(buildCoderPrompt.mock.calls.at(-1)[0]);
    expect(prompt).toMatch(/declarations?/i);
    expect(prompt).toMatch(/zero[- ]value/i);
    expect(prompt).toMatch(/logic/i);
    expect(prompt).toMatch(/never\s+(touch|edit|change|modify|move|delete)/i);
    expect(prompt).toContain(TEST_PATH);
  });
});

describe("kj code --card --skeleton records the verified red (HU-6134 AC3)", () => {
  it("records the red as verified and the skeleton files with their hashes, and the card is red_checked", async () => {
    writeContract("unverified");
    const result = await runSkeleton("verified");
    expect(result.ok).toBe(true);
    const contract = readContract(repo, CARD_ID);
    expect(contract.red).toBe("verified");
    expect(contract.files.map((f) => f.path)).toContain(TEST_PATH);
    const recorded = readFileSync(contractFile(repo, CARD_ID), "utf8");
    expect(recorded).toContain(SKELETON_PATH);
    expect(recorded).toContain(sha(SKELETON_BODY));
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("red_checked");
  });
});

describe("kj code --card --skeleton keeps the red unverified when a file still does not build or passes (HU-6134 AC4)", () => {
  it.each(["unverified", "green"])("records nothing when the re-run comes back %s", async (status) => {
    writeContract("unverified");
    const before = readFileSync(contractFile(repo, CARD_ID), "utf8");
    const result = await runSkeleton(status);
    expect(createAgent).toHaveBeenCalledTimes(1); // the skeleton was written by the coder before the re-run judged it
    expect(result.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(readFileSync(contractFile(repo, CARD_ID), "utf8")).toBe(before); // the red stays unverified, nothing recorded as skeleton
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("tests_written");
  });
});

describe("a recorded skeleton in the card's state (HU-6134 AC5)", () => {
  it("does not count as code while unchanged", async () => {
    writeContract("unverified");
    const result = await runSkeleton("verified");
    expect(result.ok).toBe(true); // the skeleton is recorded before the state is judged
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("red_checked");
  });

  it("counts as code, and the normal flow follows, once the coder changes it", async () => {
    writeContract("unverified");
    const result = await runSkeleton("verified");
    expect(result.ok).toBe(true);
    put(SKELETON_PATH, "export const MARKER_SKELETON = 1;\n");
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("code_written");
    const step = await next();
    expect(step.state).toBe("code_written");
    expect(step.command).toContain("kj review --staged");
  });
});

describe("the skeleton step's own functions (HU-6134 exports)", () => {
  it("skeletonTask tasks the coder with the declarations only, naming every tester file it must never touch", () => {
    const task = skeletonTask({ files: [{ path: TEST_PATH }, { path: "tests/other.test.js" }] });
    expect(task).toContain("## Skeleton step");
    expect(task).toMatch(/declarations?/i);
    expect(task).toMatch(/zero[- ]value/i);
    expect(task).toMatch(/no logic/i);
    expect(task).toMatch(/never touch/i);
    expect(task).toContain(TEST_PATH);
    expect(task).toContain("tests/other.test.js");
  });

  it("skeletonBaseline photographs HEAD and the tree before the coder writes the skeleton", () => {
    writeContract("unverified");
    const before = skeletonBaseline(repo);
    expect(before.base).toBe(git("rev-parse", "HEAD").trim());
    expect(before.head).toContain(BRANCH);
    expect(before.files).toBeInstanceOf(Map);
    expect([...before.files.keys()]).toContain(TEST_PATH); // the tester's file as found
    expect([...before.files.keys()]).not.toContain(SKELETON_PATH); // no skeleton yet
  });

  it("verifySkeleton records the verified red and the skeleton files when the re-run is verified", async () => {
    writeContract("unverified");
    const found = skeletonBaseline(repo);
    put(SKELETON_PATH, SKELETON_BODY); // the coder writes the skeleton
    const result = await verifySkeleton({
      projectDir: repo,
      cardId: CARD_ID,
      contract: readContract(repo, CARD_ID),
      found,
      logger,
      runTests: vi.fn(async () => ({ status: "verified" })),
    });
    expect(result.ok).toBe(true);
    expect(result.skeleton.map((f) => f.path)).toContain(SKELETON_PATH);
    expect(result.skeleton.find((f) => f.path === SKELETON_PATH).sha256).toBe(sha(SKELETON_BODY));
    const recorded = readContract(repo, CARD_ID);
    expect(recorded.red).toBe("verified");
    expect(recorded.skeleton.map((f) => f.path)).toContain(SKELETON_PATH);
    expect(await cardState({ projectDir: repo, cardId: CARD_ID, base: "main" })).toBe("red_checked");
  });

  it("verifySkeleton records nothing and puts the tree back as found when the re-run is not verified", async () => {
    writeContract("unverified");
    const before = readFileSync(contractFile(repo, CARD_ID), "utf8");
    const found = skeletonBaseline(repo);
    put(SKELETON_PATH, SKELETON_BODY); // the coder writes the skeleton
    const result = await verifySkeleton({
      projectDir: repo,
      cardId: CARD_ID,
      contract: readContract(repo, CARD_ID),
      found,
      logger,
      runTests: vi.fn(async () => ({ status: "unverified" })),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain(CARD_ID);
    expect(readFileSync(contractFile(repo, CARD_ID), "utf8")).toBe(before); // nothing recorded
    expect(existsSync(join(repo, SKELETON_PATH))).toBe(false); // the tree goes back as found: no skeleton left
  });
});