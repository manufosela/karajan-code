// HU-6158: tests that changed after kj recorded them have a way out via kj test --retry,
// with a content-addressed copy under .karajan/harness/test-contract/<card id>/<sha256> and legal routing from code_written and pr_open.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/hu/next-command.js", async (imp) => ({ ...(await imp()), readPrState: vi.fn((await imp()).readPrState) }));

const { createAgent: mockCodeAgent } = await import("../../src/agents/index.js");
const { resolveCardContext: mockCodeCard } = await import("../../src/prompts/card-context.js");
const { readPrState } = await import("../../src/hu/next-command.js");
const { assertStep } = await import("../../src/hu/step-gate.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { nextCommand } = await import("../../src/commands/next.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const { driftSection, followCopy, writeContractCopy } = await import("../../src/test/contract-copy.js");

const [CARD_ID, BRANCH, TEST_A, TEST_B, SRC] = ["HU-6158", "feat/HU-6158-drift-way-out", "tests/feature.test.js", "tests/extra.test.js", "src/feature.js"];
const [CONTRACT, COPY_DIR] = [`.karajan/harness/test-contract/${CARD_ID}.json`, `.karajan/harness/test-contract/${CARD_ID}`];
const [BASE_SRC, CODER_SRC] = ["export const feat = () => 'MARKER_BASE_SRC';\n", "export const feat = () => 'MARKER_CODER_SRC';\n"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_TEST_V1', () => { expect(1).toBe(2); });\n";
const TEST_DRIFTED = "import { expect, it } from 'vitest';\nit('MARKER_TEST_DRIFTED', () => { expect(1).toBe(3); });\n";
const TEST_PASSING = "import { expect, it } from 'vitest';\nit('MARKER_TEST_PASSING', () => { expect(1).toBe(1); });\n";
const TEST_B_V1 = "import { expect, it } from 'vitest';\nit('MARKER_TEST_B_V1', () => { expect(1).toBe(2); });\n";
const card = { huId: CARD_ID, title: "drift recovery", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Given drifted tests, when kj test --retry runs, then tester sees the diff" }] };

let parentDir, repo, extraDir, logger, exitBefore;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const copyFile = (content) => join(repo, COPY_DIR, sha(content));
const nonManifestExts = () => readdirSync(join(repo, ".karajan/harness/test-contract"), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && join(e.parentPath, e.name) !== join(repo, CONTRACT)).map((e) => extname(e.name));
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } }, development: { methodology: "tdd" }, link: { session_count: false } });
const makeTesterDeps = ({ act = () => {}, prompts = [], redObservations = [] } = {}) => ({
  resolveCardContext: vi.fn(async () => card), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); act(); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; }) })),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const outArg = args.find((a) => a.startsWith("--outputFile=")), files = args.filter((a) => a.endsWith(".test.js"));
    const src = readFileSync(join(cwd, SRC), "utf8");
    redObservations.push({ cwd, files, src });
    const hasCode = src.includes("MARKER_CODER_SRC");
    const testResults = files.map((file) => {
      const passed = hasCode || readFileSync(join(cwd, file), "utf8").includes("MARKER_TEST_PASSING");
      return { name: join(cwd, file), status: passed ? "passed" : "failed", assertionResults: [{ status: passed ? "passed" : "failed", ...(passed ? {} : { failureMessages: ["AssertionError: red"] }) }] };
    });
    if (outArg) writeFileSync(outArg.slice(13), JSON.stringify({ testResults }));
    return { exitCode: testResults.some((r) => r.status === "failed") ? 1 : 0, output: "" };
  }),
});
const runTestCmd = (deps, flags = {}) => testAuthorCommand({ config: config(), logger, flags: { card: CARD_ID, base: "main", ...flags }, deps });

beforeEach(async () => {
  exitBefore = process.exitCode; process.exitCode = undefined; vi.clearAllMocks();
  readPrState.mockImplementation((await vi.importActual("../../src/hu/next-command.js")).readPrState);
  parentDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6158-parent-")));
  repo = join(parentDir, "repo"); extraDir = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6158-ext-")));
  mkdirSync(repo, { recursive: true }); logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  mockCodeCard.mockResolvedValue(card);
  mockCodeAgent.mockReturnValue({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0 })) });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\nnode_modules/\n"); put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } })); put(SRC, BASE_SRC);
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(parentDir, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });

describe("HU-6158 contract copy and drift recovery", () => {
  it("routes to code when passing drift accompanies a new failing test", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(SRC, CODER_SRC); git("add", SRC, TEST_A); git("commit", "-qm", "feat: card code");
    put(TEST_A, TEST_DRIFTED);
    const deps = makeTesterDeps({ act: () => put(TEST_B, TEST_B_V1) });
    deps.runTestFiles = vi.fn(({ args, cwd }) => {
      const present = readFileSync(join(cwd, SRC), "utf8").includes("MARKER_CODER_SRC");
      const files = args.filter((arg) => arg.endsWith(".test.js"));
      const testResults = files.map((file) => {
        const passed = present && file === TEST_A;
        return { name: join(cwd, file), status: passed ? "passed" : "failed", assertionResults: [{ status: passed ? "passed" : "failed", failureMessages: passed ? [] : ["AssertionError: red"] }] };
      });
      const out = args.find((arg) => arg.startsWith("--outputFile="));
      if (out) writeFileSync(out.slice(13), JSON.stringify({ testResults }));
      return { exitCode: testResults.some((result) => result.status === "failed") ? 1 : 0, output: "" };
    });
    const result = await runTestCmd(deps, { retry: true });
    const recorded = JSON.parse(read(CONTRACT));
    const next = await nextCommand({ config: config(), flags: { card: CARD_ID, base: "main" }, log: () => {} });
    expect(result.ok).toBe(true);
    expect(recorded.passesNow).not.toBe(true);
    expect(next.command).toBe(`kj code --card ${CARD_ID}`);
  });
  it.each([
    ["passes", true, "kj review --staged"],
    ["fails", false, `kj code --card ${CARD_ID}`],
    ["unknown", false, "kj review --staged"],
  ])("routes a kept drift when its current run %s", async (current, passesNow, command) => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(SRC, CODER_SRC); git("add", SRC, TEST_A); git("commit", "-qm", "feat: card code");
    put(TEST_A, TEST_DRIFTED);
    const observations = [];
    const presentRuns = [];
    const deps = makeTesterDeps();
    deps.runTestFiles = vi.fn(({ args, cwd }) => {
      const src = readFileSync(join(cwd, SRC), "utf8");
      const test = readFileSync(join(cwd, TEST_A), "utf8");
      const present = src.includes("MARKER_CODER_SRC");
      if (present) presentRuns.push({ cwd, src });
      observations.push({ present, test });
      if (present && current === "unknown") return { exitCode: 2, output: "MARKER_RUN_UNAVAILABLE" };
      const passed = present && current === "passes";
      const out = args.find((arg) => arg.startsWith("--outputFile="));
      if (out) writeFileSync(out.slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST_A), status: passed ? "passed" : "failed", assertionResults: [{ status: passed ? "passed" : "failed", ...(passed ? {} : { failureMessages: ["AssertionError: red"] }) }] }] }));
      return { exitCode: passed ? 0 : 1, output: "" };
    });
    const result = await runTestCmd(deps, { retry: true });
    const recorded = JSON.parse(read(CONTRACT));
    const next = await nextCommand({ config: config(), flags: { card: CARD_ID, base: "main" }, log: () => {} });
    expect(result.ok).toBe(true);
    expect(recorded.red).toBe("verified");
    expect(recorded.passesNow === true).toBe(passesNow);
    expect(observations).toEqual(expect.arrayContaining([{ present: false, test: TEST_DRIFTED }, { present: true, test: TEST_DRIFTED }]));
    expect(presentRuns).toEqual([expect.objectContaining({ src: CODER_SRC })]);
    expect(presentRuns[0].cwd === repo || presentRuns[0].cwd.startsWith(`${repo}/`)).toBe(false);
    expect(next.command).toBe(command);
  });
  it("refuses a present-code run that writes into the project without recording a contract", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(SRC, CODER_SRC); git("add", SRC, TEST_A); git("commit", "-qm", "feat: card code");
    put(TEST_A, TEST_DRIFTED);
    const contractBefore = read(CONTRACT);
    const deps = makeTesterDeps();
    const run = deps.runTestFiles;
    deps.runTestFiles = vi.fn((options) => {
      if (readFileSync(join(options.cwd, SRC), "utf8") === CODER_SRC) put("MARKER_RUN_WRITE.txt", "MARKER_WRITE\n");
      return run(options);
    });
    const result = await runTestCmd(deps, { retry: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("MARKER_RUN_WRITE.txt");
    expect(read(CONTRACT)).toBe(contractBefore);
  });
  it("keeps hash-named copies with no extension under test-contract, and a new record leaves only the contract's file contents", async () => {
    const first = await runTestCmd(makeTesterDeps({ act: () => { put(TEST_A, TEST_V1); put(TEST_B, TEST_B_V1); } }));
    expect([first, readFileSync(copyFile(TEST_V1), "utf8"), readFileSync(copyFile(TEST_B_V1), "utf8"), nonManifestExts()]).toEqual([
      expect.objectContaining({ ok: true, red: "verified" }), TEST_V1, TEST_B_V1, ["", ""],
    ]);

    put(SRC, CODER_SRC); // leave code in the tree so test_retry --drop is legal from code_written
    const taskFile = join(extraDir, "findings.md");
    writeFileSync(taskFile, "MARKER_DROP_FINDING\n");
    const retried = await runTestCmd(makeTesterDeps({ act: () => { rmSync(join(repo, TEST_B)); put(TEST_A, TEST_DRIFTED); } }), { retry: true, drop: [TEST_B], taskFile });
    expect([retried, readFileSync(copyFile(TEST_DRIFTED), "utf8"), readdirSync(join(repo, COPY_DIR)), nonManifestExts()]).toEqual([
      expect.objectContaining({ ok: true, red: "verified" }), TEST_DRIFTED, [sha(TEST_DRIFTED)], [""],
    ]);
  });

  it("breaks the code_written deadlock: kj code refuses naming a legal step, and kj test --retry reaches the tester with the diff before findings", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(SRC, CODER_SRC); put(TEST_A, TEST_DRIFTED);
    const codeRefusal = await codeCommand({ task: "fix", config: config(), logger, flags: { card: CARD_ID, retry: true, base: "main", agentNote: "MARKER_NOTE" } });
    expect([codeRefusal.ok, process.exitCode, codeRefusal.error]).toEqual([false, 1, expect.stringContaining(`kj test --card ${CARD_ID} --retry`)]);
    expect(codeRefusal.error).not.toContain("again");
    expect(await assertStep({ projectDir: repo, cardId: CARD_ID, step: "test_retry", base: "main" })).toMatchObject({ legal: true, state: "code_written", step: "test_retry" });

    process.exitCode = undefined;
    const prompts = [];
    const retryRes = await runTestCmd(makeTesterDeps({ prompts }), { retry: true });
    expect([retryRes, prompts.length]).toMatchObject([{ ok: true, red: "verified" }, 1]);
    expect(prompts[0]).toContain(TEST_A);
    expect(prompts[0]).toMatch(/^-.*MARKER_TEST_V1/m);
    expect(prompts[0]).toMatch(/^\+.*MARKER_TEST_DRIFTED/m);
    expect(prompts[0]).toMatch(/criteria/i);
    expect(prompts[0]).toMatch(/keep/i);
    expect(prompts[0]).toMatch(/put.*back|restore/i);

    put(TEST_A, TEST_V1);
    const taskFile = join(extraDir, "findings.md");
    writeFileSync(taskFile, "MARKER_REVIEW_FINDING\n");
    const promptsWithFindings = [];
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_DRIFTED), prompts: promptsWithFindings }), { retry: true, taskFile });
    expect(promptsWithFindings[0].indexOf(TEST_A)).toBeGreaterThan(-1);
    expect(promptsWithFindings[0].indexOf(TEST_A)).toBeLessThan(promptsWithFindings[0].indexOf("MARKER_REVIEW_FINDING"));
  });

  it("on drifted tests in code_written: refuses passing tests keeping contract/copy/tree, records restored original, and records kept drift when red", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    const contractBefore = read(CONTRACT);
    put(SRC, CODER_SRC); put(TEST_A, TEST_DRIFTED);
    const passRes = await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_PASSING) }), { retry: true });
    expect([passRes.ok, passRes.error, process.exitCode, read(CONTRACT), readFileSync(copyFile(TEST_V1), "utf8"), read(TEST_A), read(SRC)]).toEqual([
      false, expect.stringMatching(/already pass/i), 1, contractBefore, TEST_V1, TEST_DRIFTED, CODER_SRC,
    ]);
    process.exitCode = undefined;
    const backRes = await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }), { retry: true });
    expect([backRes, JSON.parse(read(CONTRACT)).files, readFileSync(copyFile(TEST_V1), "utf8"), read(SRC)]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_V1) }] }),
      [{ path: TEST_A, sha256: sha(TEST_V1) }], TEST_V1, CODER_SRC,
    ]);
    put(TEST_A, TEST_DRIFTED);
    const observations = [];
    const keptRes = await runTestCmd(makeTesterDeps({ redObservations: observations }), { retry: true });
    expect([keptRes, observations[0].files, JSON.parse(read(CONTRACT)).files, readFileSync(copyFile(TEST_DRIFTED), "utf8"), read(SRC)]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }] }),
      expect.arrayContaining([TEST_A]), [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }], TEST_DRIFTED, CODER_SRC,
    ]);
  });

  it("tells the tester when a drifted contract test is gone from disk and allows restoring it", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(SRC, CODER_SRC); rmSync(join(repo, TEST_A));
    const prompts = [];
    const res = await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1), prompts }), { retry: true });
    expect(res).toMatchObject({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_V1) }] });
    expect(prompts[0]).toContain(TEST_A);
    expect(prompts[0]).toMatch(/gone|deleted|missing|removed/i);
  });

  it("asks red of committed drifted tests (alone and with a new test) and refuses when a committed drifted test passes without card code", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(TEST_A, TEST_PASSING); git("add", TEST_A); git("commit", "-qm", "commit passing"); put(SRC, CODER_SRC);
    const [contractBefore, obsPass] = [read(CONTRACT), []];
    const resPass = await runTestCmd(makeTesterDeps(), { retry: true });
    expect([resPass.ok, process.exitCode, read(CONTRACT)]).toEqual([false, 1, contractBefore]);
    process.exitCode = undefined;
    const resPassWithNew = await runTestCmd(makeTesterDeps({ act: () => put(TEST_B, TEST_B_V1), redObservations: obsPass }), { retry: true });
    expect([resPassWithNew.ok, process.exitCode, read(CONTRACT), obsPass[0]?.files]).toEqual([false, 1, contractBefore, expect.arrayContaining([TEST_A, TEST_B])]);
    process.exitCode = undefined;
    put(TEST_A, TEST_DRIFTED); git("add", TEST_A); git("commit", "-qm", "commit drifted");
    const [obsAlone, obsWithNew] = [[], []];
    expect([await runTestCmd(makeTesterDeps({ redObservations: obsAlone }), { retry: true }), obsAlone[0].files]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }] }), expect.arrayContaining([TEST_A]),
    ]);
    put(TEST_A, TEST_V1); git("add", TEST_A); git("commit", "-qm", "commit reverted drift");
    const resFail = await runTestCmd(makeTesterDeps({ act: () => put(TEST_B, TEST_B_V1), redObservations: obsWithNew }), { retry: true });
    expect([resFail, obsWithNew[0]?.files]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_B, sha256: sha(TEST_B_V1) }, { path: TEST_A, sha256: sha(TEST_V1) }] }),
      expect.arrayContaining([TEST_A, TEST_B]),
    ]);
  });

  it("says kj kept no copy and goes on with the tests as they are for a legacy contract without a copy", async () => {
    put(TEST_A, TEST_DRIFTED); put(SRC, CODER_SRC);
    put(CONTRACT, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: TEST_A, sha256: sha(TEST_V1) }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
    const prompts = [];
    const res = await runTestCmd(makeTesterDeps({ prompts }), { retry: true });
    expect([res, prompts[0], readFileSync(copyFile(TEST_DRIFTED), "utf8")]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }] }),
      expect.stringContaining(TEST_A), TEST_DRIFTED,
    ]);
    expect(prompts[0]).toMatch(/no copy/i);
    expect(prompts[0]).toMatch(/unknown|what changed/i);
  });

  it("never reads or writes a copy path outside the project", async () => {
    const outsideFile = join(parentDir, "outside.test.js");
    writeFileSync(outsideFile, "// MARKER_OUTSIDE_CONTENT\n");
    put(TEST_A, TEST_DRIFTED); put(SRC, CODER_SRC);
    put(CONTRACT, JSON.stringify({ card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", files: [{ path: TEST_A, sha256: sha(TEST_V1) }, { path: "../outside.test.js", sha256: sha("x") }], red: "verified", at: "2026-01-01T00:00:00.000Z" }));
    const prompts = [];
    const res = await runTestCmd(makeTesterDeps({ prompts }), { retry: true });
    expect([res.ok, prompts.join("\n"), readFileSync(outsideFile, "utf8"), existsSync(join(repo, ".karajan/harness/test-contract/outside.test.js"))]).toEqual([
      false, expect.not.stringContaining("MARKER_OUTSIDE_CONTENT"), "// MARKER_OUTSIDE_CONTENT\n", false,
    ]);
  });

  it("in pr_open, when code is committed and tests drifted, kj code names a legal step and kj test --retry checks drifted red against the card start", async () => {
    expect(await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }))).toMatchObject({ ok: true, red: "verified" });
    put(SRC, CODER_SRC); git("add", SRC); git("commit", "-qm", "feat: card code");
    put(TEST_A, TEST_DRIFTED); git("add", TEST_A); git("commit", "-qm", "feat: PR drift");
    git("remote", "add", "origin", "https://example.invalid/repo.git");
    readPrState.mockResolvedValue({ pr: { state: "open", number: 42 }, warning: null });
    const codeRefusal = await codeCommand({ task: "pr follow-up", config: config(), logger, flags: { card: CARD_ID, retry: true, base: "main", agentNote: "MARKER_PR_DELIVERY" } });
    expect([codeRefusal.ok, process.exitCode, codeRefusal.error]).toEqual([false, 1, expect.stringContaining(`kj test --card ${CARD_ID} --retry`)]);
    expect(codeRefusal.error).not.toContain("again");
    expect(await assertStep({ projectDir: repo, cardId: CARD_ID, step: "test_retry", base: "main" })).toEqual({ legal: true, state: "pr_open", step: "test_retry", next: "merge" });

    process.exitCode = undefined;
    const [backObs, keptPrompts, keptObs] = [[], [], []];
    expect([await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1), redObservations: backObs }), { retry: true }), backObs[0]?.src]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_V1) }] }), BASE_SRC,
    ]);
    put(TEST_A, TEST_DRIFTED);
    const kept = await runTestCmd(makeTesterDeps({ prompts: keptPrompts, redObservations: keptObs }), { retry: true });
    expect([kept, keptObs[0]?.src, keptPrompts[0]]).toEqual([
      expect.objectContaining({ ok: true, red: "verified", files: [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }] }), BASE_SRC, expect.stringContaining(TEST_A),
    ]);
    expect(keptPrompts[0]).toMatch(/^-.*MARKER_TEST_V1/m);
    expect(keptPrompts[0]).toMatch(/^\+.*MARKER_TEST_DRIFTED/m);
    put(TEST_A, TEST_PASSING); git("add", TEST_A); git("commit", "-qm", "feat: passing drift");
    const contractBefore = read(CONTRACT);
    const passRefusal = await runTestCmd(makeTesterDeps(), { retry: true });
    expect([passRefusal.ok, passRefusal.error, process.exitCode, read(CONTRACT)]).toEqual([false, expect.stringMatching(/already pass/i), 1, contractBefore]);
  });

  it("kj next names kj test --card <id> --retry directly when recorded tests drifted without code in the tree", async () => {
    await runTestCmd(makeTesterDeps({ act: () => put(TEST_A, TEST_V1) }));
    put(TEST_A, TEST_DRIFTED);
    const out = [];
    const next = await nextCommand({ config: config(), flags: { card: CARD_ID, base: "main" }, log: (line) => out.push(line) });
    expect([next, next.before, out.join("\n")]).toEqual([
      expect.objectContaining({ state: "tests_written", step: "test_retry", command: `kj test --card ${CARD_ID} --retry` }),
      undefined, expect.stringContaining(`kj test --card ${CARD_ID} --retry`),
    ]);
  });

  it("writeContractCopy, followCopy, and driftSection store by sha256 without paths, follow merges, and format drift", () => {
    put(TEST_A, TEST_V1); put(TEST_B, TEST_B_V1);
    followCopy({ projectDir: repo, cardId: CARD_ID, merged: [TEST_A] });
    expect(existsSync(join(repo, COPY_DIR))).toBe(false);
    writeContractCopy({ projectDir: repo, cardId: CARD_ID, paths: [TEST_A], logger });
    expect(readdirSync(join(repo, COPY_DIR))).toEqual([sha(TEST_V1)]);
    put(TEST_A, TEST_DRIFTED);
    followCopy({ projectDir: repo, cardId: CARD_ID, renamed: [{ from: TEST_A, to: TEST_B }], merged: [TEST_A] });
    expect([existsSync(copyFile(TEST_DRIFTED)), existsSync(join(repo, COPY_DIR, TEST_A))]).toEqual([true, false]);
    rmSync(join(repo, TEST_B)); put(TEST_A, TEST_PASSING);
    const section = driftSection(repo, CARD_ID, [{ path: TEST_A, sha256: sha(TEST_DRIFTED) }, { path: TEST_B, sha256: sha(TEST_B_V1) }]);
    expect(section).toContain(TEST_A);
    expect(section).toMatch(/^-.*MARKER_TEST_DRIFTED/m);
    expect(section).toMatch(/^\+.*MARKER_TEST_PASSING/m);
    expect(section).toContain(TEST_B);
    expect(section).toMatch(/no copy/i);
  });
});
