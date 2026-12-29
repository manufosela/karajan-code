// HU-6302: kj next and kj test do not count kj's own contract commit as a commit of the card,
// while size measurement, diff review, and opening a pull request still include every commit.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const agentReview = vi.fn();
vi.mock("../../src/agents/index.js", () => ({ createAgent: () => ({ reviewTask: agentReview }) }));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "agy"].map((name) => ({ name, available: true })),
}));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: async () => ({ available: true, projectKey: "k", blocking: [], advisory: [], totalProject: 0, covered: ["src/feature.js"], uncovered: [] }),
}));

import { nextCommand } from "../../src/commands/next.js";
import { prCommand } from "../../src/commands/pr.js";
import { branchSize, perCommitSize, prSizeCommand } from "../../src/commands/pr-size.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { commitContract } from "../../src/environment/contract-commit.js";
import { uncoveredCommits } from "../../src/git/pr-branch.js";
import { cardState } from "../../src/hu/card-flow.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const CARD = "HU-0001";
const TEST_REL = "tests/hu0001.test.js";
const PASS_TEST = "import { expect, it } from 'vitest'; it('MARKER_PASS', () => expect(1).toBe(1));\n";
const FAIL_TEST = "import { expect, it } from 'vitest'; it('MARKER_FAIL', () => expect(1).toBe(2));\n";
const KJ_CONTRACT_MSG = "chore(kj): el contrato del método, generado por kj";
const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), fxPath = process.env.KJ_TEST_GH_FIXTURE, fx = JSON.parse(readFileSync(fxPath, "utf8"));
if (args[0] === "repo" && args[1] === "view") { process.stdout.write("acme/app\\n"); process.exit(0); }
if (args[0] === "pr" && args[1] === "view") {
  if (!fx.pr) { process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }
  const oid = execFileSync("git", ["-C", fx.originDir, "rev-parse", "refs/heads/" + fx.pr.headRefName], { encoding: "utf8" }).trim();
  process.stdout.write(JSON.stringify({ ...fx.pr, headRefOid: oid }) + "\\n"); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const head = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const base = args[args.indexOf("--base") + 1] ?? "main";
  const url = "https://github.com/acme/app/pull/77";
  fx.pr = { number: 77, state: "OPEN", url, baseRefName: base, headRefName: head };
  writeFileSync(fxPath, JSON.stringify(fx)); process.stdout.write(url + "\\n"); process.exit(0);
}
if (args[0] === "api" && args.some((a) => a.endsWith("/reviews"))) { process.stdout.write(args.includes("POST") ? "{}\\n" : "[]\\n"); process.exit(0); }
process.stdout.write("{}\\n");
`;

describe("HU-6302: kj next and kj test ignore kj's own contract commit", () => {
  let root, dir, plansDir, previousPlans, previousExit, logger;

  const gitIn = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
      env: isolatedGitEnv(),
      encoding: "utf8",
    });
  const git = (...args) => gitIn(dir, ...args);
  const put = (rel, body, cwd = dir) => {
    fs.mkdirSync(path.join(cwd, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), body);
  };
  const noPr = async () => {
    throw Object.assign(new Error("no pr"), { stderr: "no pull requests found for branch\n" });
  };
  const runNext = async (json = false) => {
    const out = [];
    const res = await nextCommand({ config: { projectDir: dir }, flags: { card: CARD, base: "main", json }, log: (line) => out.push(line), runGh: noPr });
    return { res, text: out.join("\n") };
  };
  const generateContract = (linesCount = 4) => {
    const claudeLines = Array.from({ length: linesCount }, (_, i) => `# MARKER_CONTRACT_${i}`).join("\n") + "\n";
    put("CLAUDE.md", claudeLines);
    put("AGENTS.md", "# MARKER_AGENTS\n");
    put(".karajan/review-gate", "x\n");
    put(".claude/skills/kj-run/SKILL.md", "# MARKER_SKILL\n");
  };
  const commitContractOn = (branch, linesCount = 4) => {
    git("checkout", "-qb", branch);
    generateContract(linesCount);
    return commitContract({ projectDir: dir, baseBranch: "main" });
  };
  const vitestRunner = (failing) => ({ args, cwd }) => {
    const idx = args.findIndex((a) => a.startsWith("--outputFile="));
    const report = args[idx].slice("--outputFile=".length);
    const results = args.slice(idx + 1).map((file) => ({
      name: path.join(cwd, file),
      status: failing ? "failed" : "passed",
      assertionResults: [failing ? { status: "failed", failureMessages: ["AssertionError: MARKER_RED"] } : { status: "passed" }],
    }));
    fs.writeFileSync(report, JSON.stringify({ testResults: results }));
    return { exitCode: failing ? 1 : 0, output: "" };
  };
  const runTestRound = async ({ body, failing }) => {
    await savePlan(dir, { planId: "p-6302", version: 2, hus: [{ id: "hu_6302", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: "sw", acceptance_criteria: ["Given MARKER_AC"] }] });
    const createAgent = vi.fn(() => ({ runTask: vi.fn(async () => { put(TEST_REL, body); return { ok: true, provider: "agy" }; }) }));
    const deps = {
      resolveCardContext: vi.fn(async () => ({ huId: CARD, task_type: "sw", title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] })),
      assertAgentsAvailable: vi.fn(),
      takeCard: vi.fn(),
      resolveRagContext: vi.fn(async () => null),
      pinnedCommands: vi.fn(async () => ({})),
      createAgent,
      runTestFiles: vi.fn(vitestRunner(failing)),
    };
    const config = { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } };
    const result = await testAuthorCommand({ config, logger, flags: { card: CARD, base: "main" }, deps });
    return { result, createAgent };
  };

  beforeEach(() => {
    previousPlans = process.env.KJ_PLANS_DIR;
    previousExit = process.exitCode;
    process.exitCode = undefined;
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6302-")));
    dir = path.join(root, "repo");
    plansDir = path.join(root, "plans");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(plansDir, { recursive: true });
    process.env.KJ_PLANS_DIR = plansDir;
    logger = createNoopLoggerWithContext();
    agentReview.mockReset();
    git("init", "-q", "-b", "main");
    git("config", "user.name", "tester");
    git("config", "user.email", "tester@example.com");
    put(".gitignore", "node_modules/\n.karajan/*\n!.karajan/review-gate\n.reviews/\n");
    put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
    put("src/app.js", "export const MARKER_APP = 1;\n");
    put("docs/notes.md", "# MARKER_NOTES\n");
    git("add", "-A");
    git("commit", "-qm", "chore: init");
  });

  afterEach(() => {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR;
    else process.env.KJ_PLANS_DIR = previousPlans;
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("treats a card branch cut from a branch holding kj's contract commit as new and names kj test in kj next", async () => {
    expect(commitContractOn("chore/kj").committed).toBe(true);
    expect(git("log", "-1", "--format=%s").trim()).toBe(KJ_CONTRACT_MSG);

    git("checkout", "-qb", `feat/${CARD}`);
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("new");

    const { res, text } = await runNext();
    expect(res).toMatchObject({ state: "new", step: "test", command: `kj test --card ${CARD}` });
    expect(text).toBe(`${CARD}: new\nnext: kj test --card ${CARD}`);
    const jsonOut = await runNext(true);
    expect(JSON.parse(jsonOut.text)).toMatchObject({ state: "new", next: "test", command: `kj test --card ${CARD}` });
  });

  it("treats the card's own branch with only kj's contract commit ahead of base as new and names kj test in kj next", async () => {
    expect(commitContractOn(`feat/${CARD}`).committed).toBe(true);

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("new");
    const { res, text } = await runNext();
    expect(res).toMatchObject({ state: "new", step: "test", command: `kj test --card ${CARD}` });
    expect(text).toBe(`${CARD}: new\nnext: kj test --card ${CARD}`);
  });

  it("treats the card's own branch with only a card-stamped contract commit ahead of base as new", async () => {
    git("checkout", "-qb", `feat/${CARD}`);
    generateContract();
    git("add", "CLAUDE.md", "AGENTS.md", ".karajan/review-gate", ".claude/skills/kj-run/SKILL.md");
    git("commit", "-qm", `${KJ_CONTRACT_MSG} (${CARD})`);

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("new");
  });

  it("runs the tester round with kj test instead of refusing with 'test is not legal from committed'", async () => {
    expect(commitContractOn("chore/kj").committed).toBe(true);
    git("checkout", "-qb", `feat/${CARD}`);

    const { result, createAgent } = await runTestRound({ body: FAIL_TEST, failing: true });
    expect(result).toMatchObject({ ok: true, card: CARD, red: "verified" });
    expect(result.error).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
    expect(createAgent).toHaveBeenCalledOnce();
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("red_checked");
  });

  it("does not count kj's contract commit in kj test's own-commit check, keeping an all-green round as greenFromStart", async () => {
    expect(commitContractOn(`feat/${CARD}`).committed).toBe(true);

    const { result } = await runTestRound({ body: PASS_TEST, failing: false });
    expect(result).toMatchObject({ ok: true, card: CARD, red: "green", greenFromStart: true });
    expect(result.error).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, ".karajan", "harness", "test-contract", `${CARD}.json`), "utf8"));
    expect(saved).toMatchObject({ card: CARD, red: "green", greenFromStart: true });
  });

  it("counts card commits alongside kj's contract commit so cardState follows from them and kj test refuses from committed", async () => {
    expect(commitContractOn(`feat/${CARD}`).committed).toBe(true);
    put("src/feature.js", "export const MARKER_FEATURE = 1;\n");
    git("add", "src/feature.js");
    git("commit", "-qm", "feat: MARKER_CARD_COMMIT");

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("committed");
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main", pr: { state: "open" } })).toBe("pr_open");
    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main", pr: { state: "merged" } })).toBe("merged");

    const { result, createAgent } = await runTestRound({ body: FAIL_TEST, failing: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("test is not legal from committed");
    expect(createAgent).not.toHaveBeenCalled();
  });

  it("counts a commit with kj's contract message as the card's work when it also carries a non-contract file", async () => {
    git("checkout", "-qb", `feat/${CARD}`);
    put("CLAUDE.md", "# MARKER_CONTRACT\n");
    put("src/outside.js", "export const MARKER_OUTSIDE = 1;\n");
    git("add", "CLAUDE.md", "src/outside.js");
    git("commit", "-qm", KJ_CONTRACT_MSG);

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("committed");
    expect(await assertStep({ projectDir: dir, cardId: CARD, step: "test", base: "main" })).toMatchObject({ legal: false, state: "committed" });
  });

  it("counts a commit with kj's contract message that renames a non-contract file into a contract path as the card's work", async () => {
    git("config", "diff.renames", "true");
    git("checkout", "-qb", `feat/${CARD}`);
    git("mv", "docs/notes.md", "AGENTS.md");
    git("commit", "-qm", KJ_CONTRACT_MSG);

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("committed");
    expect(await assertStep({ projectDir: dir, cardId: CARD, step: "test", base: "main" })).toMatchObject({ legal: false, state: "committed" });
  });

  it("counts a person's commit of a contract file with another message as the card's work", async () => {
    git("checkout", "-qb", `feat/${CARD}`);
    put("CLAUDE.md", "# MARKER_HUMAN_EDIT\n");
    git("add", "CLAUDE.md");
    git("commit", "-qm", "docs: update CLAUDE.md for MARKER_CARD");

    expect(await cardState({ projectDir: dir, cardId: CARD, base: "main" })).toBe("committed");
    expect(await assertStep({ projectDir: dir, cardId: CARD, step: "test", base: "main" })).toMatchObject({ legal: false, state: "committed" });
  });

  it("still includes kj's contract commit when measuring PR size and reviewing the branch diff", async () => {
    expect(commitContractOn(`feat/${CARD}`, 10).committed).toBe(true); // 10 lines CLAUDE.md + 1 AGENTS.md + 1 review-gate + 1 SKILL.md = 13 lines
    const contractSha = git("rev-parse", "--short=7", "HEAD").trim();
    put("src/feature.js", "export const MARKER_FEATURE_A = 1;\nexport const MARKER_FEATURE_B = 2;\n");
    git("add", "src/feature.js");
    git("commit", "-qm", "feat: MARKER_FEATURE");

    expect(await branchSize({ projectDir: dir, base: "main" })).toMatchObject({ added: 15, net: 15, codeNet: 15 });
    expect(await perCommitSize({ projectDir: dir, base: "main" })).toMatchObject({ commits: 2, added: 15, net: 13, codeNet: 13 });
    const sizeOut = [];
    const sizeRes = await prSizeCommand({ config: { projectDir: dir }, flags: { base: "main", limit: "10" }, logger: { info: (l) => sizeOut.push(l), error: (l) => sizeOut.push(l) } });
    expect(sizeRes.over).toBe(true);

    agentReview.mockResolvedValue({ ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }) });
    seedRagLedger(dir, ["src/feature.js"]);
    await savePlan(dir, { planId: "p-6302-rev", version: 2, hus: [{ id: "hu_6302", short_id: CARD, title: "MARKER_REVIEW_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
    vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(root, "no-privacy.yml"));
    const prevCwd = process.cwd();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    process.chdir(dir);
    let record;
    try {
      record = await reviewGateCommand({ config: { projectDir: dir, roles: { reviewer: { provider: "codex" } } }, flags: { range: "main..HEAD" } });
    } finally {
      process.chdir(prevCwd);
      logSpy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(record.verdict).toBe("approved");
    const prompt = agentReview.mock.calls[0][0].prompt;
    expect(prompt).toContain("MARKER_CONTRACT_0");
    expect(prompt).toContain("MARKER_FEATURE_A");
    expect(prompt).toContain(`### ${contractSha}`);
  });

  it("still includes kj's contract commit in uncoveredCommits and PR creation when opening a pull request", async () => {
    const originDir = path.join(root, "origin.git");
    const fakeBin = path.join(root, "bin");
    const fxPath = path.join(root, "gh-fx.json");
    fs.mkdirSync(originDir, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });
    gitIn(originDir, "init", "--bare", "-q", "-b", "main");
    git("remote", "add", "origin", originDir);
    git("push", "-q", "-u", "origin", "main");

    expect(commitContractOn(`feat/${CARD}`).committed).toBe(true);
    const contractSha = git("rev-parse", "HEAD").trim();

    put("src/feature.js", "export const MARKER_PR_CODE = 1;\n");
    git("add", "src/feature.js");
    git("commit", "-qm", "feat: MARKER_CARD_WORK");
    const cardSha = git("rev-parse", "HEAD").trim();
    await saveVerdict(dir, git("diff", `${cardSha}^`, cardSha), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/feature.js"] } });

    expect(await uncoveredCommits({ projectDir: dir, base: "main" })).toEqual([{ sha: contractSha, header: KJ_CONTRACT_MSG }]);

    fs.writeFileSync(path.join(fakeBin, "gh"), FAKE_GH);
    fs.chmodSync(path.join(fakeBin, "gh"), 0o755);
    fs.writeFileSync(fxPath, JSON.stringify({ originDir, pr: null }));
    await savePlan(dir, { planId: "p-6302-pr", version: 2, hus: [{ id: "hu_6302", short_id: CARD, title: "MARKER_PR_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
    vi.stubEnv("PATH", `${fakeBin}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv("KJ_TEST_GH_FIXTURE", fxPath);
    vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(root, "no-privacy.yml"));

    const reviewedRanges = [];
    const review = vi.fn(async ({ range }) => {
      reviewedRanges.push(range);
      const sha = range.split("..").at(-1);
      await saveVerdict(dir, git("diff", `${sha}^`, sha), { verdict: "approved", reviewer: "codex" });
      return { ok: true, exitCode: 0 };
    });
    const runRole = vi.fn(async () => ({ output: JSON.stringify({ title: "feat: MARKER_PR_TITLE", body: "MARKER_PR_BODY" }), provider: "claude", model: "MARKER_MODEL" }));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const pr = await prCommand({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" } } }, flags: { card: CARD, base: "main", json: true }, deps: { review, runRole } });
      expect(pr).toMatchObject({ number: 77, created: true });
    } finally {
      logSpy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(reviewedRanges).toEqual([`${contractSha}^..${contractSha}`]);
    const prPrompt = runRole.mock.calls[0][0].prompt;
    expect(prPrompt).toContain(KJ_CONTRACT_MSG);
    expect(prPrompt).toContain("feat: MARKER_CARD_WORK");
  });
});
