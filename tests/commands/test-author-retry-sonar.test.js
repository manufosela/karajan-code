// HU-5484: kj test --retry keeps sonar findings (file undefined, path in description) that name a tester's file; kj code --retry keeps seeing every finding unchanged.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { rejectedReview } from "../../src/review/retry-findings.js";
import { formatSonarFinding } from "../../src/review/sonar-pregate.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn() }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { buildCoderPrompt } = await import("../../src/prompts/coder.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");

let repo, logger, exitBefore;
const [CARD_ID, TEST_A, TEST_B, SRC_A] = ["HU-7", "tests/s.test.js", "tests/sub/kept.test.js", "src/a.js"];
const [HEAD_A, CODER_A] = ["export const a = 1;\n", "export const a = 2; // MARKER_CODER_A\n"];
const [OLD_TEST, KEPT_TEST, NEW_TEST] = ["// MARKER_OLD\n", "// MARKER_KEPT\n", "// MARKER_NEW\n"].map((m) => `import { it, expect } from 'vitest'; ${m}`);
const M = {
  testLine: "MARKER_SONAR_TEST_LINE",
  testNoLine: "MARKER_SONAR_TEST_NOLINE",
  source: "MARKER_SONAR_SOURCE",
  otherDir: "MARKER_SONAR_OTHER_DIR",
  extraSuffix: "MARKER_SONAR_EXTRA_SUFFIX",
  noFile: "MARKER_SONAR_NO_FILE",
  reviewSrc: "MARKER_REVIEW_SRC",
  reviewTest: "MARKER_REVIEW_TEST",
  reviewWhole: "MARKER_REVIEW_WHOLE",
};
const card = { huId: CARD_ID, title: "slugify", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const sha = (t) => createHash("sha256").update(t).digest("hex");
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" } });
const put = (p, t) => { mkdirSync(join(repo, p, ".."), { recursive: true }); writeFileSync(join(repo, p), t); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const sonarIssue = (path, message, { severity = "CRITICAL", rule = "javascript:S2699", line } = {}) => ({ severity, file: undefined, description: formatSonarFinding({ component: `proj:${path}`, severity, rule, line, message }) });
const rejectSonar = (issues) => saveVerdict(repo, git("diff", "--cached"), { verdict: "rejected", reviewer: "sonar", issues });
const failReport = (args, cwd, paths) => writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })) }));
const testerDeps = (files, prompts = []) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), runTestFiles: vi.fn(), takeCard: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); Object.entries(files).forEach(([p, t]) => put(p, t)); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
});
const retryTester = (deps) => testAuthorCommand({ config: config(), logger, flags: { card: CARD_ID, retry: true }, deps });

const ALL_SONAR_ISSUES = [
  sonarIssue(TEST_A, `${M.testLine} add assertion`, { line: 12 }),
  sonarIssue(TEST_B, `${M.testNoLine} file issue`, { severity: "BLOCKER", rule: "javascript:S1135" }),
  sonarIssue(SRC_A, `${M.source} reduce complexity`, { rule: "javascript:S3776", line: 5 }),
  sonarIssue(`other/${TEST_A}`, `${M.otherDir} wrong dir`, { line: 3 }),
  sonarIssue(`${TEST_A}.extra`, `${M.extraSuffix} wrong ext`, { line: 3 }),
  { severity: "high", file: undefined, description: `Sonar is mandatory for code — ${M.noFile} server down` },
];

beforeEach(() => {
  exitBefore = process.exitCode;
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-sonar-"));
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  buildCoderPrompt.mockImplementation(async ({ task }) => task);
  git("init", "-q"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } })); put(SRC_A, HEAD_A); put(".gitignore", ".karajan/\n"); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  put(TEST_A, OLD_TEST); put(TEST_B, KEPT_TEST); put(SRC_A, CODER_A); git("add", TEST_A, TEST_B, SRC_A);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: TEST_A, sha256: sha(OLD_TEST) }, { path: TEST_B, sha256: sha(KEPT_TEST) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

describe("kj test --retry with sonar findings (HU-5484)", () => {
  it("keeps sonar findings whose description names a tester's file (with or without line) and sends only those to the tester", async () => {
    await rejectSonar(ALL_SONAR_ISSUES);
    const prompts = []; const d = testerDeps({ [TEST_A]: NEW_TEST }, prompts);
    d.runTestFiles.mockImplementation(({ args, cwd }) => { failReport(args, cwd, [TEST_A, TEST_B]); return { exitCode: 1, output: "" }; });
    const result = await retryTester(d);
    expect(result).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts[0]).toContain(M.testLine);
    expect(prompts[0]).toContain(M.testNoLine);
    expect(prompts[0]).not.toContain(M.source);
    expect(prompts[0]).not.toContain(M.otherDir);
    expect(prompts[0]).not.toContain(M.extraSuffix);
    expect(prompts[0]).not.toContain(M.noFile);
    expect(readFileSync(join(repo, SRC_A), "utf8")).toBe(CODER_A);
  });

  it("refuses kj test --retry when a sonar rejection names none of the tester's files", async () => {
    await rejectSonar(ALL_SONAR_ISSUES.slice(2));
    const d = testerDeps({ [TEST_A]: NEW_TEST });
    const result = await retryTester(d);
    expect(result.ok).toBe(false);
    expect(d.createAgent).not.toHaveBeenCalled();
    expect(result.error).toMatch(/no findings on the tester's files/i);
  });

  it("rejectedReview with files keeps matching file-undefined sonar findings and excludes non-matching ones", async () => {
    await rejectSonar(ALL_SONAR_ISSUES);
    const review = await rejectedReview({ projectDir: repo, files: [TEST_A, TEST_B] });
    expect(review).toMatchObject({ reviewer: "sonar", count: 2 });
    expect(review.section).toContain(M.testLine);
    expect(review.section).toContain(M.testNoLine);
    expect(review.section).not.toContain(M.source);
    expect(review.section).not.toContain(M.otherDir);
    expect(review.section).not.toContain(M.extraSuffix);
    expect(review.section).not.toContain(M.noFile);
  });

  it("kj code --retry keeps seeing every finding of sonar and reviewer rejections, unchanged", async () => {
    await rejectSonar(ALL_SONAR_ISSUES);
    const sonarReview = await rejectedReview({ projectDir: repo });
    const coderPrompts = [];
    createAgent.mockReturnValue({ runTask: vi.fn(async ({ prompt }) => { coderPrompts.push(prompt); put("src/coder-output.js", `export const out = ${coderPrompts.length};\n`); return { ok: true, output: "done", exitCode: 0 }; }) });
    resolveCardContext.mockResolvedValueOnce(card);
    const r1 = await codeCommand({ task: "fix findings", config: config(), logger, flags: { card: CARD_ID, retry: true } });
    expect(sonarReview).toMatchObject({ reviewer: "sonar", count: 6 });
    expect(r1.ok).toBe(true);
    for (const marker of [M.testLine, M.testNoLine, M.source, M.otherDir, M.extraSuffix, M.noFile]) {
      expect(coderPrompts[0]).toContain(marker);
    }

    await saveVerdict(repo, git("diff", "--cached"), {
      verdict: "rejected", reviewer: "codex", unanchored: [],
      issues: [
        { id: "R-1", severity: "high", file: SRC_A, line: 1, description: M.reviewSrc, suggested_fix: "guard" },
        { id: "R-2", severity: "high", file: TEST_A, line: 1, description: M.reviewTest, suggested_fix: "tighten" },
        { id: "R-3", severity: "medium", file: undefined, description: M.reviewWhole },
      ],
    });
    resolveCardContext.mockResolvedValueOnce(card);
    const r2 = await codeCommand({ task: "fix findings", config: config(), logger, flags: { card: CARD_ID, retry: true } });
    expect(r2.ok).toBe(true);
    expect(coderPrompts[1]).toContain(M.reviewSrc);
    expect(coderPrompts[1]).toContain(M.reviewTest);
    expect(coderPrompts[1]).toContain(M.reviewWhole);
  });
});
