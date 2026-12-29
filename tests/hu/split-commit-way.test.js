// HU-6282: kj reviews and commits the staged part of an oversized split; the rest waits.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

import { commitCommand } from "../../src/commands/commit.js";
import { nextCommand } from "../../src/commands/next.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { cardState, deriveCardState } from "../../src/hu/card-flow.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { withKarajanHome } from "../../src/utils/paths.js";

const CARD = "HU-6282";
const BRANCH = `feat/${CARD}-split-commit-way`;
const WORKFLOW = "name: budget\non: pull_request\njobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - name: budget\n        run: node kj.js pr-size --limit 200\n";
const lines = (n, tag = "LINE") => `${Array.from({ length: n }, (_, i) => `MARKER_${tag}_${i}`).join("\n")}\n`;
const noPr = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

let repo, plansDir, priorPlans, priorExit, cwdBefore;
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const cfg = (extra = {}) => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, ...extra });
const roleFn = () => vi.fn(async () => ({ output: JSON.stringify({ header: "feat: MARKER_HEADER", body: "" }), provider: "claude", model: "MARKER_MODEL" }));

async function stagePart(files, verdict = null) {
  for (const [file, content] of Object.entries(files)) put(file, typeof content === "number" ? lines(content) : content);
  git("add", "--", ...Object.keys(files));
  const diff = git("diff", "--cached");
  if (verdict) await saveVerdict(repo, diff, { branch: BRANCH, reviewer: "codex", issues: [], ...verdict });
  return diff;
}

async function runNext(json = false) {
  const out = [];
  const result = await nextCommand({ config: cfg(), flags: { card: CARD, base: "main", json }, log: (s) => out.push(s), runGh: noPr });
  return { result, text: out.join("\n") };
}

async function runReview() {
  process.exitCode = 0;
  reviewMock.mockClear();
  const out = [];
  const say = (...args) => out.push(args.join(" "));
  const spies = [vi.spyOn(console, "log").mockImplementation(say), vi.spyOn(console, "warn").mockImplementation(say)];
  try {
    const result = await reviewGateCommand({ config: cfg(), flags: { staged: true }, logger: { info: say, warn: say, error: say } });
    return { result, out: out.join("\n"), exit: process.exitCode };
  } finally {
    spies.forEach((s) => s.mockRestore());
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  }
}

beforeEach(async () => {
  cwdBefore = process.cwd();
  priorPlans = process.env.KJ_PLANS_DIR;
  priorExit = process.exitCode;
  process.exitCode = 0;
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-6282-")));
  plansDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-6282-plans-")));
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
  await savePlan(repo, {
    planId: "plan-6282", version: 2,
    hus: [{ id: "hu_6282", short_id: CARD, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_GIVEN, when MARKER_WHEN, then MARKER_THEN"] }],
  });
  process.chdir(repo);
  reviewMock.mockReset().mockImplementation(async ({ diff, projectDir }) =>
    saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "codex", branch: BRANCH, issues: [] }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwdBefore);
  process.exitCode = priorExit;
  if (priorPlans === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = priorPlans;
  rmSync(repo, { recursive: true, force: true });
  rmSync(plansDir, { recursive: true, force: true });
});

describe("HU-6282: split commit way", () => {
  it.each([
    ["approved", { verdict: "approved" }, "approved"],
    ["rejected_1", { verdict: "rejected" }, "rejected_1"],
    ["settled_by_solomon", { verdict: "approved", reviewer: "solomon:agy", arbitration: { ruling: "approve" } }, "settled_by_solomon"],
  ])("deriveCardState returns %s with splitting and code_written without it", (_label, verdict, expected) => {
    const base = { changedFiles: ["src/a.js", "src/b.js"], unreviewedFiles: ["src/b.js"], verdict };
    expect(deriveCardState(base)).toBe("code_written");
    expect(deriveCardState({ ...base, splitting: false })).toBe("code_written");
    expect(deriveCardState({ ...base, splitting: true })).toBe(expected);
  });

  it("cardState keeps the verdict on a blocking oversized split for approved, rejected_1 and settled_by_solomon", async () => {
    const diff = await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
    put("src/b.js", lines(120));
    put("tests/b.test.js", lines(20));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");
    await saveVerdict(repo, diff, { branch: BRANCH, verdict: "rejected", reviewer: "codex", issues: [] });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("rejected_1");
    await saveVerdict(repo, diff, { branch: BRANCH, verdict: "approved", reviewer: "solomon:agy", arbitration: { ruling: "approve" } });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("settled_by_solomon");
  });

  it("cardState stays code_written when the whole fits, when commit_size warns, or with no workflow", async () => {
    await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
    put("src/b.js", lines(30));
    put("tests/b.test.js", lines(20));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");

    put("src/b.js", lines(120));
    put(".karajan/kj.config.yml", "method_gates:\n  commit_size: warn\n");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
    expect((await runNext()).result.before).toContain("git --literal-pathspecs add");

    rmSync(join(repo, ".karajan/kj.config.yml"));
    git("rm", "-q", ".github/workflows/shrink-budget.yml");
    git("commit", "-qm", "chore: drop workflow");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
  });

  it("detects a split using review size rules (exempt docs stay out; test budget counts)", async () => {
    await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
    put("docs/guide.md", lines(250));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");

    rmSync(join(repo, "docs/guide.md"));
    await stagePart({ "tests/a.test.js": 250 }, { verdict: "approved" });
    put("tests/b.test.js", lines(200));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");
  });

  it("nextCommand reviews the staged part without git add and names waiting files; stages all otherwise", async () => {
    put("src/a.js", lines(150));
    put("tests/a.test.js", lines(20));
    put("src/b.js", lines(120));
    put("tests/b.test.js", lines(20));
    const unstaged = await runNext();
    expect(unstaged.result.before).toContain("git --literal-pathspecs add");

    git("add", "--", "src/a.js", "tests/a.test.js");
    const splitText = await runNext(false);
    const splitJson = JSON.parse((await runNext(true)).text);
    expect(splitText.result.command).toBe("kj review --staged");
    expect(splitText.result.before ?? null).toBeNull();
    expect(splitText.text).toContain("kj review --staged");
    expect(splitText.text).not.toMatch(/git\b.*\badd/);
    expect(splitText.text).toContain("src/b.js");
    expect(splitText.text).toContain("tests/b.test.js");
    expect(splitText.text).toMatch(/wait|next commit/i);
    expect(splitJson.command).toBe("kj review --staged");
    expect(splitJson.before).toBeNull();
    expect(splitJson.waiting?.toSorted()).toEqual(["src/b.js", "tests/b.test.js"]);

    put("src/b.js", lines(30));
    const fitsText = await runNext(false);
    const fitsJson = JSON.parse((await runNext(true)).text);
    expect(fitsText.result.before).toContain("git --literal-pathspecs add");
    expect(fitsText.result.before).toContain("src/b.js");
    expect(fitsJson.waiting ?? []).toEqual([]);
  });

  it("treats an oversized staged part as not a split and refuses kj commit", async () => {
    await stagePart({ "src/a.js": 150, "src/c.js": 60, "tests/a.test.js": 20 }, { verdict: "approved" });
    put("src/b.js", lines(50));
    put("tests/b.test.js", lines(20));
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
    await expect(commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole } })).rejects.toThrow();
    expect(runRole).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
  });

  it("walks the whole split-commit way until the tree is clean and two commits hold all lines", async () => {
    const [aSrc, aTest, bSrc, bTest] = [lines(150, "A"), lines(20, "TA"), lines(120, "B"), lines(20, "TB")];
    const head0 = git("rev-parse", "HEAD").trim();
    await stagePart({ "src/a.js": aSrc, "tests/a.test.js": aTest, "src/b.js": bSrc, "tests/b.test.js": bTest });
    seedRagLedger(repo, ["src/a.js", "tests/a.test.js", "src/b.js", "tests/b.test.js"]);

    const refused = await runReview();
    expect(refused.result).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    expect(reviewMock).not.toHaveBeenCalled();
    const idx = refused.out.indexOf("git restore --staged -- ");
    expect(idx).toBeGreaterThan(-1);
    const restoreCmd = refused.out.slice(idx).split("\n")[0].trim();
    const afterRestore = refused.out.slice(idx + restoreCmd.length);
    expect(restoreCmd).toContain("src/b.js");
    expect(restoreCmd).toContain("tests/b.test.js");
    expect(restoreCmd).not.toContain("src/a.js");
    expect(restoreCmd).not.toContain("tests/a.test.js");
    expect(afterRestore).toContain("kj review --staged");
    expect(afterRestore).toMatch(/next commit/i);

    execFileSync("sh", ["-c", restoreCmd], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
    expect((await runNext()).result.command).toBe("kj review --staged");
    expect((await runReview()).result.verdict).toBe("approved");
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");

    await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } });
    const c1 = git("rev-parse", "HEAD").trim();
    expect(c1).not.toBe(head0);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(bSrc);
    expect(readFileSync(join(repo, "tests/b.test.js"), "utf8")).toBe(bTest);

    const nextRest = await runNext();
    expect(nextRest.result.command).toBe("kj review --staged");
    expect(nextRest.result.before).toContain("git --literal-pathspecs add -- ");
    expect(nextRest.result.before).toContain("src/b.js");
    expect(nextRest.result.before).toContain("tests/b.test.js");

    execFileSync("sh", ["-c", nextRest.result.before], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
    expect((await runReview()).result.verdict).toBe("approved");
    await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } });
    const c2 = git("rev-parse", "HEAD").trim();
    expect(c2).not.toBe(c1);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(git("show", `${c1}:src/a.js`)).toBe(aSrc);
    expect(git("show", `${c1}:tests/a.test.js`)).toBe(aTest);
    expect(git("show", `${c2}:src/b.js`)).toBe(bSrc);
    expect(git("show", `${c2}:tests/b.test.js`)).toBe(bTest);
  });

  it("proposes the next split if the rest after committing the first part is still over the limit", async () => {
    await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
    await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } });
    await stagePart({ "src/b.js": 120, "tests/b.test.js": 20, "src/c.js": 120, "tests/c.test.js": 20 });
    seedRagLedger(repo, ["src/b.js", "tests/b.test.js", "src/c.js", "tests/c.test.js"]);
    const nextRefusal = await runReview();
    expect(nextRefusal.result).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    const restoreLine = nextRefusal.out.split("\n").find((l) => l.includes("git restore --staged -- "));
    expect(restoreLine).toBeDefined();
    expect(restoreLine).toContain("src/c.js");
    expect(restoreLine).toContain("tests/c.test.js");
  });

  it("reads method_gates.commit_size: block from KARAJAN_HOME when the project has no workflow", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "kj-6282-home-")));
    try {
      writeFileSync(join(home, "kj.config.yml"), "method_gates:\n  commit_size: block\n");
      git("rm", "-q", ".github/workflows/shrink-budget.yml");
      git("commit", "-qm", "chore: drop workflow");
      await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
      put("src/b.js", lines(120));
      const state = await withKarajanHome(home, () => cardState({ projectDir: repo, cardId: CARD, base: "main" }));
      expect(state).toBe("approved");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("reads method_gates.commit_size: warn from KARAJAN_HOME even when the project has a workflow", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "kj-6282-home-")));
    try {
      writeFileSync(join(home, "kj.config.yml"), "method_gates:\n  commit_size: warn\n");
      await stagePart({ "src/a.js": 150, "tests/a.test.js": 20 }, { verdict: "approved" });
      put("src/b.js", lines(120));
      const state = await withKarajanHome(home, () => cardState({ projectDir: repo, cardId: CARD, base: "main" }));
      expect(state).toBe("code_written");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("treats a non-ASCII untracked file as part of the oversized work so the card stays approved", async () => {
    await stagePart({ "src/a.js": 150 }, { verdict: "approved" });
    put("src/año.js", lines(120));
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");
  });

  it("does not treat a partially staged file as a split and recovers through stage, split, review and commit", async () => {
    const [aFull, bSrc] = [`${lines(150, "A")}MARKER_A_EXTRA\n`, lines(120, "B")];
    await stagePart({ "src/a.js": lines(150, "A") }, { verdict: "approved" });
    put("src/a.js", aFull);
    put("src/b.js", bSrc);

    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");
    const nextText = await runNext(false);
    const nextJson = JSON.parse((await runNext(true)).text);
    expect(nextText.result.before).toContain("git --literal-pathspecs add");
    expect(nextText.result.before).toContain("src/a.js");
    expect(nextText.result.before).toContain("src/b.js");
    expect(nextText.text).toContain(nextText.result.before);
    expect(nextText.text).not.toMatch(/wait|next commit/i);
    expect(nextJson.waiting ?? []).toEqual([]);

    execFileSync("sh", ["-c", nextText.result.before], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
    seedRagLedger(repo, ["src/a.js", "src/b.js"]);
    const refused = await runReview();
    expect(refused.result).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    const idx = refused.out.indexOf("git restore --staged -- ");
    expect(idx).toBeGreaterThan(-1);
    const restoreCmd = refused.out.slice(idx).split("\n")[0].trim();
    expect(restoreCmd).toContain("src/b.js");
    expect(restoreCmd).not.toContain("src/a.js");

    execFileSync("sh", ["-c", restoreCmd], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
    expect((await runReview()).result.verdict).toBe("approved");
    await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } });
    const c1 = git("rev-parse", "HEAD").trim();
    expect(git("show", `${c1}:src/a.js`)).toBe(aFull);
    expect(readFileSync(join(repo, "src/b.js"), "utf8")).toBe(bSrc);
    expect(git("status", "--porcelain").trim()).toBe("?? src/b.js");
  });
});
