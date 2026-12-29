// HU-6258: kj commit refuses a staged diff over the size limit under the same rule as kj review --staged, before the commiter role runs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitCommand } from "../../src/commands/commit.js";
import { stagedSizeRefusal } from "../../src/commands/review-gate.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { cardState } from "../../src/hu/card-flow.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const CARD = "HU-6258";
const BRANCH = `feat/${CARD}-commit-size`;
const ENV_KEYS = ["KJ_PLANS_DIR", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const WORKFLOW = "name: budget\non: pull_request\njobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - name: budget\n        run: node kj.js pr-size --limit 200\n";
const OVERSIZED = { "src/a.js": 150, "src/b.js": 120, "tests/a.test.js": 21, "tests/b.test.js": 32 };
const lines = (n) => `${Array.from({ length: n }, (_, i) => `MARKER_LINE_${i}`).join("\n")}\n`;

let repo, plansDir, savedEnv, exit0;
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const cfg = (extra = {}) => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } }, ...extra });
const roleFn = () => vi.fn(async () => ({ output: JSON.stringify({ header: "feat: MARKER_HEADER", body: "" }), provider: "claude", model: "MARKER_MODEL" }));
const commitWorkflow = () => {
  git("checkout", "-q", "main");
  put(".github/workflows/shrink-budget.yml", WORKFLOW);
  git("add", ".github/workflows/shrink-budget.yml");
  git("commit", "-qm", "chore: shrink-budget");
  git("checkout", "-q", BRANCH);
  git("merge", "-q", "--ff-only", "main");
};
async function stageAndApprove(files, verdict = {}) {
  for (const [file, count] of Object.entries(files)) put(file, lines(count));
  git("add", "--", ...Object.keys(files));
  const diff = git("diff", "--cached");
  await saveVerdict(repo, diff, { branch: BRANCH, verdict: "approved", reviewer: "codex", ...verdict });
  return diff;
}

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  exit0 = process.exitCode;
  process.exitCode = 0;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-commit-size-")));
  plansDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-commit-size-plans-")));
  process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("src/seed.js", "export const seed = 0;\n");
  git("add", ".gitignore", "src/seed.js");
  git("commit", "-qm", "chore: init");
  git("checkout", "-qb", BRANCH);
  await savePlan(repo, {
    planId: "plan-6258", version: 2,
    hus: [{ id: "hu_6258", short_id: CARD, title: "MARKER_CARD_TITLE", status: "running", acceptance_criteria: ["Given MARKER_GIVEN, when MARKER_WHEN, then MARKER_THEN"] }],
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = exit0;
  for (const k of ENV_KEYS) savedEnv[k] === undefined ? delete process.env[k] : (process.env[k] = savedEnv[k]);
  rmSync(repo, { recursive: true, force: true });
  rmSync(plansDir, { recursive: true, force: true });
});

describe("kj commit --card size gate (HU-6258)", () => {
  it("prints only the commit JSON when an allowed diff triggers size notices", async () => {
    commitWorkflow();
    await stageAndApprove({ "src/a.js": 170, "docs/guide.md": 10 });
    const res = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main", json: true }, deps: { runRole: roleFn() } });
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(console.log.mock.calls[0][0])).toMatchObject({ sha: res.sha, header: "feat: MARKER_HEADER" });
    expect(git("rev-parse", "--short", "HEAD").trim()).toBe(res.sha);
  });

  it("prints the commit line before any size notices for an allowed diff", async () => {
    commitWorkflow();
    await stageAndApprove({ "src/a.js": 170, "docs/guide.md": 10 });
    const headBefore = git("rev-parse", "HEAD").trim();
    const res = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } });
    expect(git("rev-parse", "HEAD").trim()).not.toBe(headBefore);
    expect(console.log.mock.calls[0][0]).toContain(`${res.sha} ${res.header}`);
  });

  it("refuses an oversized diff in JSON mode without writing to stdout", async () => {
    commitWorkflow();
    await stageAndApprove(OVERSIZED);
    const headBefore = git("rev-parse", "HEAD").trim();
    const err = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main", json: true }, deps: { runRole: roleFn() } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    for (const pattern of [/\b270\b/, /\b53\b/, /\b200\b/, /\b400\b/]) expect(err.message).toMatch(pattern);
    expect(console.log).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
  });

  it("refuses an oversized approved diff when shrink-budget workflow names pr-size, without calling commiter or changing state", async () => {
    commitWorkflow();
    const diff = await stageAndApprove(OVERSIZED);
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();
    expect(existsSync(join(repo, ".git", "hooks", "pre-commit"))).toBe(false);
    const err = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    for (const pattern of [/\b270\b/, /\b53\b/, /\b200\b/, /\b400\b/]) expect(err.message).toMatch(pattern);
    const restoreLine = err.message.split("\n").find((l) => l.includes("git --literal-pathspecs restore --staged -- "));
    expect(restoreLine).toBeDefined();
    expect(restoreLine).toMatch(/(['"])src\/b\.js\1/);
    expect(restoreLine).toMatch(/(['"])tests\/b\.test\.js\1/);
    expect(restoreLine).not.toContain("src/a.js");
    expect(restoreLine).not.toContain("tests/a.test.js");
    const nonRestore = err.message.split("\n").filter((l) => !l.includes("git --literal-pathspecs restore --staged -- ")).join("\n");
    expect(nonRestore).toContain("src/a.js");
    expect(nonRestore).toContain("tests/a.test.js");
    expect(runRole).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git("diff", "--cached")).toBe(diff);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");
  });

  it("refuses an oversized diff with method_gates.commit_size block and no workflow, and also when settled by Solomon", async () => {
    const diff = await stageAndApprove(OVERSIZED);
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();
    const err = await commitCommand({ config: cfg({ method_gates: { commit_size: "block" } }), flags: { card: CARD, base: "main" }, deps: { runRole } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    for (const pattern of [/\b270\b/, /\b53\b/, /\b200\b/, /\b400\b/]) expect(err.message).toMatch(pattern);
    expect(err.message).toContain("git --literal-pathspecs restore --staged -- ");
    expect(err.message).toContain("src/a.js");
    expect(err.message).toContain("tests/a.test.js");
    expect(runRole).not.toHaveBeenCalled();
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git("diff", "--cached")).toBe(diff);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");

    await saveVerdict(repo, diff, { branch: BRANCH, verdict: "approved", reviewer: "solomon:agy", arbitration: { ruling: "approve" } });
    const solErr = await commitCommand({ config: cfg({ method_gates: { commit_size: "block" } }), flags: { card: CARD, base: "main" }, deps: { runRole } }).catch((e) => e);
    expect(solErr).toBeInstanceOf(Error);
    expect(solErr.message).toMatch(/\b270\b/);
    expect(runRole).not.toHaveBeenCalled();
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("settled_by_solomon");
  });

  it.each([
    ["within the limits with the workflow", true, {}, { "src/a.js": 50, "tests/a.test.js": 10 }],
    ["oversized with commit_size warn and the workflow", true, { commit_size: "warn" }, OVERSIZED],
    ["oversized with no workflow and nothing written", false, {}, OVERSIZED],
  ])("commits as today when %s", async (_label, hasWorkflow, method_gates, files) => {
    if (hasWorkflow) commitWorkflow();
    await stageAndApprove(files);
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();

    const res = await commitCommand({ config: cfg({ method_gates }), flags: { card: CARD, base: "main" }, deps: { runRole } });
    expect(res.header).toBe("feat: MARKER_HEADER");
    expect(runRole).toHaveBeenCalledTimes(1);
    expect(git("rev-parse", "HEAD").trim()).not.toBe(headBefore);
    expect(git("status", "--porcelain").trim()).toBe("");
  });

  it("stops the cycle with its reason and launches nothing when --cycle refuses an oversized diff", async () => {
    commitWorkflow();
    await stageAndApprove(OVERSIZED);
    const runRole = roleFn();
    const launch = vi.fn(async () => ({ ok: true }));

    const err = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole, launch } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(launch).not.toHaveBeenCalled();
    expect(runRole).not.toHaveBeenCalled();
    const ev = readCardEvents(repo, CARD).at(-1);
    expect(ev).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, outcome: "failed", next: null, stop: "anomaly" });
    expect(ev.reason).toContain(err.message);
    expect(ev.reason).toMatch(/\b270\b/);
    expect(ev.reason).toContain("git --literal-pathspecs restore --staged -- ");
  });

  it("refuses a merge in progress with its own message even when the base branch brings over 200 lines", async () => {
    commitWorkflow();
    put("src/card.js", "export const card = 1;\n");
    git("add", "src/card.js");
    git("commit", "-qm", "feat: card");
    git("checkout", "-q", "main");
    put("src/base-growth.js", lines(250));
    git("add", "src/base-growth.js");
    git("commit", "-qm", "feat: base growth");
    git("checkout", "-q", BRANCH);
    git("merge", "--no-commit", "--no-ff", "main");
    const diff = git("diff", "--cached");
    await saveVerdict(repo, diff, { branch: BRANCH, verdict: "approved", reviewer: "codex" });
    const runRole = roleFn();
    const headBefore = git("rev-parse", "HEAD").trim();

    const err = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/git commit --no-edit/);
    expect(err.message).not.toMatch(/pr-size|partition the commit/i);
    expect(runRole).not.toHaveBeenCalled();
    expect(existsSync(join(repo, ".git", "MERGE_HEAD"))).toBe(true);
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
  });

  it("stagedSizeRefusal returns null within limits and { reason, split } when over the enforced limit, restoring cwd", async () => {
    commitWorkflow();
    const cwdBefore = process.cwd();
    put("src/a.js", lines(10));
    git("add", "src/a.js");
    expect(await stagedSizeRefusal({ config: cfg(), projectDir: repo })).toBeNull();
    expect(process.cwd()).toBe(cwdBefore);

    await stageAndApprove(OVERSIZED);
    const refusal = await stagedSizeRefusal({ config: cfg(), projectDir: repo });
    expect(refusal).not.toBeNull();
    expect(refusal.reason).toMatch(/\b270\b/);
    expect(refusal.reason).toMatch(/\b200\b/);
    expect(refusal.split.join("\n")).toContain("git --literal-pathspecs restore --staged -- ");
    expect(process.cwd()).toBe(cwdBefore);
  });
});
