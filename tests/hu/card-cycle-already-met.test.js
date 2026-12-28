// HU-6237: kj test --cycle delivers the tests of a card already met (greenFromStart), handles review rejections, and states it in the PR.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR_HU6237", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ testAuthorCommand }, { reviewGateCommand }, { commitCommand }, { prCommand }] = await Promise.all([
  import("../../src/commands/test-author.js"),
  import("../../src/commands/review-gate.js"),
  import("../../src/commands/commit.js"),
  import("../../src/commands/pr.js"),
]);

const [CARD, BRANCH, SRC, TEST_A, TEST_B] = ["HU-6237", "feat/HU-6237-already-met", "src/app.js", "tests/a.test.js", "tests/b.test.js"];
const PASS_A = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("MARKER_PASS_A", () => { assert.equal(1, 1); });\n';
const PASS_B = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("MARKER_PASS_B", () => { assert.equal(2, 2); });\n';
const ALREADY_MET_LINE = "The code already did what this card asks for: this pull request adds the tests that prove it.";
const ENV_KEYS = ["PATH", "KJ_PLANS_DIR", "KJ_PRIVACY_CONFIG", "KJ_TEST_GH_FIXTURE", "GH_TOKEN", "GITHUB_TOKEN", "GH_REPO", "GH_HOST", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];

const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), fxPath = process.env.KJ_TEST_GH_FIXTURE, fx = JSON.parse(readFileSync(fxPath, "utf8"));
const flag = (ns) => { for (let i = 0; i < args.length; i += 1) { if (ns.includes(args[i])) return args[i + 1] ?? null; const h = ns.find((n) => args[i].startsWith(n + "=")); if (h) return args[i].slice(h.length + 1); } return null; };
const emit = (d) => process.stdout.write((typeof d === "string" ? d : JSON.stringify(d)) + "\\n");
const save = () => writeFileSync(fxPath, JSON.stringify(fx));
if (args[0] === "repo" && args[1] === "view") { emit(fx.repo ?? "acme/app"); process.exit(0); }
if (args[0] === "pr" && args[1] === "view") {
  if (!fx.pr) { process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }
  const pr = { ...fx.pr };
  if (fx.originDir && pr.headRefName && pr.baseRefName) try {
    pr.headRefOid = execFileSync("git", ["-C", fx.originDir, "rev-parse", "refs/heads/" + pr.headRefName], { encoding: "utf8" }).trim();
  } catch {}
  const fs = flag(["--json"]);
  emit(fs ? Object.fromEntries(fs.split(",").filter((f) => f in pr).map((f) => [f, pr[f]])) : pr); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const bf = flag(["--body-file"]), body = bf ? readFileSync(bf, "utf8") : flag(["--body"]);
  const head = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(), base = flag(["--base"]) ?? "main";
  const url = "https://github.com/" + (fx.repo ?? "acme/app") + "/pull/77";
  fx.created = { title: flag(["--title"]), body, base, head };
  fx.pr = { number: 77, state: "OPEN", url, baseRefName: base, headRefName: head, author: { login: "MARKER_AUTHOR" } };
  save(); emit(url); process.exit(0);
}
if (args[0] === "api" && args.some((a) => a.endsWith("/reviews"))) {
  if (args.includes("POST")) { fx.reviews = [...(fx.reviews ?? []), { body: (args.find((a) => a.startsWith("body=")) ?? "").slice(5) }]; save(); }
  else emit(fx.reviews ?? []);
  process.exit(0);
}
if (args[0] !== "label") emit({});
`;

let root, originDir, repo, plansDir, fxPath, logger, savedEnv, cwd0, exit0;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
const put = (rel, body) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };
const readFx = () => JSON.parse(readFileSync(fxPath, "utf8"));
const stagedList = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
const cmdsOf = (launch) => launch.mock.calls.map(([s]) => (typeof s === "string" ? s : s?.command ?? ""));
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const noteOf = (prompt) => prompt.split("## Note\n")[1]?.split("\n## ")[0] ?? "";
const cfg = () => ({
  projectDir: repo, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } },
});
const seedCard = async (task_type = "sw") => savePlan(repo, {
  planId: "p-6237", version: 2, hus: [{ id: "hu_6237", short_id: CARD, title: "MARKER_CARD_TITLE", status: "running", task_type, acceptance_criteria: ["Given MARKER_AC"] }],
});
const runGreenTester = (launch = mkLaunch()) => testAuthorCommand({
  config: cfg(), logger, flags: { card: CARD, cycle: true },
  deps: {
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), launch,
    createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST_A, PASS_A); put(TEST_B, PASS_B); return { ok: true, output: "done", exitCode: 0, provider: "gemini" }; }) })),
  },
});
const reviewReturning = (verdict) => async ({ diff, projectDir, sonar, rag, ui }) =>
  saveVerdict(projectDir, diff, { branch: BRANCH, reviewer: "codex", model: "gpt-5.3-codex", unanchored: [], sonar, rag, ui, ...verdict });
const commitApproved = async (msg, files) => {
  for (const [k, v] of Object.entries(files)) put(k, v);
  git("add", ...Object.keys(files));
  await saveVerdict(repo, git("diff", "--cached"), { branch: BRANCH, verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: Object.keys(files) } });
  git("commit", "-qm", msg);
};
const writeContract = ({ red = "green", greenFromStart = false, files = [[TEST_A, PASS_A], [TEST_B, PASS_B]] } = {}) => {
  const entries = files.map(([file, body]) => { put(file, body); return { path: file, sha256: sha(body) }; });
  put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red, ...(greenFromStart ? { greenFromStart: true } : {}), files: entries }));
};
const prRole = (body = "## What\nMARKER_BODY") => vi.fn(async () => ({ output: JSON.stringify({ title: "test: MARKER_PR", body }), provider: "claude", model: "MARKER_M" }));
const commitRole = () => async () => ({ output: JSON.stringify({ header: "test: MARKER_GREEN_START", body: "" }), provider: "claude", model: "claude-sonnet-4-6" });

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  [cwd0, exit0] = [process.cwd(), process.exitCode];
  process.exitCode = 0;
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6237-")));
  [originDir, repo, plansDir] = ["origin.git", "repo", "plans"].map((d) => join(root, d));
  const fakeBin = join(root, "bin");
  mkdirSync(originDir); mkdirSync(plansDir); mkdirSync(fakeBin);
  fxPath = join(root, "gh-fx.json");
  writeFileSync(join(fakeBin, "gh"), FAKE_GH); chmodSync(join(fakeBin, "gh"), 0o755);
  writeFileSync(fxPath, JSON.stringify({ repo: "acme/app", originDir, pr: null, reviews: [] }));
  delete process.env.GH_TOKEN; delete process.env.GITHUB_TOKEN; delete process.env.GH_REPO; delete process.env.GH_HOST;
  Object.assign(process.env, {
    PATH: `${fakeBin}${delimiter}${savedEnv.PATH}`, KJ_PLANS_DIR: plansDir, KJ_PRIVACY_CONFIG: join(root, "no-privacy.yml"),
    KJ_TEST_GH_FIXTURE: fxPath, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  });
  logger = createNoopLoggerWithContext();
  for (const fn of ["log", "warn", "error"]) vi.spyOn(console, fn).mockImplementation(() => {});
  execFileSync("git", ["init", "--bare", "-q", "-b", "main", originDir], { env: isolatedGitEnv(), stdio: "pipe" });
  execFileSync("git", ["clone", "-q", originDir, repo], { env: isolatedGitEnv(), stdio: "pipe" });
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
  put(SRC, "export const MARKER_APP = 1;\n");
  git("add", "-A"); git("commit", "-qm", "chore: base"); git("push", "-q", "-u", "origin", "main");
  git("checkout", "-qb", BRANCH);
  process.chdir(repo);
  await seedCard("sw");
  seedRagLedger(repo, [SRC, TEST_A, TEST_B]);
  reviewMock.mockReset().mockImplementation(reviewReturning({ verdict: "approved", issues: [] }));
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(root, { recursive: true, force: true });
});

describe("HU-6237: card cycle already met (greenFromStart)", () => {
  it("testAuthorCommand --cycle keeps green-from-start tests on sw, stages them by name, launches review, and records green from the start (not red green)", async () => {
    const launch = mkLaunch();
    const res = await runGreenTester(launch);
    const hop = readCardEvents(repo, CARD).at(-1);
    expect(res).toMatchObject({ ok: true, greenFromStart: true });
    expect(res.cycle.stop).toBeUndefined();
    expect(stagedList()).toEqual([TEST_A, TEST_B]);
    expect(cmdsOf(launch)).toEqual(["kj review --staged --cycle"]);
    expect(hop).toMatchObject({ next: "kj review --staged --cycle" });
    expect(hop.stop).toBeUndefined();
    expect(hop.outcome).toMatch(/from the start/i);
    expect(hop.outcome).not.toContain("red green");
  });

  it("reviewGateCommand --cycle over the staged greenFromStart diff launches commit when approved and test --retry when rejected", async () => {
    await runGreenTester();
    const [lRej, lApp] = [mkLaunch(), mkLaunch()];
    reviewMock.mockImplementationOnce(reviewReturning({
      verdict: "rejected",
      issues: [{ id: "T-1", severity: "high", category: "correctness", file: TEST_A, line: 1, description: "MARKER_PROVES_NOTHING", suggested_fix: "assert real behavior" }],
    }));
    await reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch: lRej } });
    await reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch: lApp } });
    expect(cmdsOf(lRej)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect(cmdsOf(lApp)).toEqual([`kj commit --card ${CARD} --cycle`]);
  });

  it("commitCommand --cycle commits the approved greenFromStart tests and launches kj pr --card <id> --cycle", async () => {
    await runGreenTester();
    await reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch: mkLaunch() } });
    const launch = mkLaunch();
    const res = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true }, deps: { launch, runRole: commitRole() } });
    const hop = readCardEvents(repo, CARD).at(-1);
    expect(git("rev-parse", "--short", "HEAD").trim()).toBe(res.sha);
    expect(cmdsOf(launch)).toEqual([`kj pr --card ${CARD} --cycle`]);
    expect(hop).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, outcome: `committed ${res.sha}`, next: `kj pr --card ${CARD} --cycle` });
    expect(hop.stop).toBeUndefined();
  });

  it("kj pr puts the already-met line in the body and the same fact in the Note section, without repeating it when the role already wrote it", async () => {
    await runGreenTester();
    await reviewGateCommand({ config: cfg(), logger, flags: { staged: true, cycle: true }, deps: { launch: mkLaunch() } });
    await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true }, deps: { launch: mkLaunch(), runRole: commitRole() } });
    const roleWithout = prRole("## What\nMARKER_BODY_WITHOUT");
    await prCommand({ config: cfg(), flags: { card: CARD, cycle: true }, deps: { runRole: roleWithout, launch: mkLaunch() } });
    const firstBody = readFx().created.body;
    const firstNote = noteOf(roleWithout.mock.calls[0][0].prompt);

    git("checkout", "-qb", `${BRANCH}-repeat`, "main");
    writeContract({ red: "green", greenFromStart: true });
    await commitApproved("test: MARKER_REPEAT", { [TEST_A]: PASS_A, [TEST_B]: PASS_B });
    writeFileSync(fxPath, JSON.stringify({ repo: "acme/app", originDir, pr: null, reviews: [] }));
    const roleWith = prRole(`## What\n${ALREADY_MET_LINE}\nMARKER_BODY_WITH`);
    await prCommand({ config: cfg(), flags: { card: CARD }, deps: { runRole: roleWith } });
    const secondBody = readFx().created.body;

    expect(firstNote).toMatch(/already/i);
    expect(firstNote).toMatch(/tests?/i);
    expect(firstBody).toContain(ALREADY_MET_LINE);
    expect(secondBody.split(ALREADY_MET_LINE)).toHaveLength(2);
  });

  it.each([
    ["a verified red card", "sw", "verified", { [TEST_A]: PASS_A, [SRC]: "export const MARKER_APP = 2;\n" }],
    ["an add-tests card", "add-tests", "green", { [TEST_A]: PASS_A }],
    ["a card with no contract", "sw", null, { [SRC]: "export const MARKER_APP = 2;\n" }],
  ])("kj pr omits both the already-met line and note for %s", async (_label, taskType, red, files) => {
    await seedCard(taskType);
    if (red) writeContract({ red, greenFromStart: false, files: [[TEST_A, PASS_A]] });
    await commitApproved("feat: MARKER_OTHER", files);
    const role = prRole("## What\nMARKER_OTHER_BODY");
    await prCommand({ config: cfg(), flags: { card: CARD }, deps: { runRole: role } });
    const note = noteOf(role.mock.calls[0][0].prompt);
    expect(note).not.toMatch(/already/i);
    expect(readFx().created.body).not.toContain(ALREADY_MET_LINE);
  });

  it("kj pr omits the already-met line when a greenFromStart branch also has code besides the tests", async () => {
    writeContract({ red: "green", greenFromStart: true });
    await commitApproved("test: MARKER_TESTS_FIRST", { [TEST_A]: PASS_A, [TEST_B]: PASS_B });
    await commitApproved("fix: MARKER_CODER_WORKED", { [SRC]: "export const MARKER_APP = 2;\n" });
    const role = prRole("## What\nMARKER_MIXED_BODY");
    await prCommand({ config: cfg(), flags: { card: CARD }, deps: { runRole: role } });
    const note = noteOf(role.mock.calls[0][0].prompt);
    expect(note).not.toMatch(/already/i);
    expect(readFx().created.body).not.toContain(ALREADY_MET_LINE);
  });
});
