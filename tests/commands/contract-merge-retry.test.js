// HU-6108: retries accept a recorded test changed by a committed merge of the base branch (or a hand-resolved conflict with an approved verdict), and refuse any other edit.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => ({ huId: "HU-7", title: "merge" })) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

import { mergeBinding } from "../../src/review/merge-scope.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { followMergedContract } from "../../src/test/merged-contract.js";
const { createAgent } = await import("../../src/agents/index.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");

const TEST = "tests/a.test.js", OTHER = "tests/b.test.js", LOG = "CHANGELOG.md", CONTRACT = ".karajan/harness/test-contract/HU-7.json";
const BASE_TEST = "// MARKER_TOP\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
const BASE_OTHER = "it('b', () => {\n  expect(2).toBe(2);\n});\n";
const MAIN_TEST = "// MARKER_MAIN_TOP\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
const sha = (s) => createHash("sha256").update(s).digest("hex");

let repo, exitBefore, logger, runTask, contractsBeforeTester;
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path) => readFileSync(join(repo, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8", stdio: "pipe" });
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" } });
const record = (files = [{ path: TEST, sha256: sha(BASE_TEST) }]) => put(CONTRACT, JSON.stringify({ card: "HU-7", ranBy: "codex", red: "verified", files }, null, 2));
const loggedLines = () => [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].flat().map(String);
const setOriginMain = (oid = git("rev-parse", "main").trim()) => { git("update-ref", "refs/remotes/origin/main", oid); git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"); };
const commitOn = (branch, files, message) => {
  git("checkout", "-q", branch);
  for (const [path, text] of Object.entries(files)) put(path, text);
  git("add", "--", ...Object.keys(files));
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD").trim();
};
const startMerge = (branch = "main") => {
  const head = git("rev-parse", "HEAD").trim();
  try { git("merge", "--no-ff", "--no-commit", branch); } catch (err) { if (err.status !== 1) throw err; }
  return [head, git("rev-parse", "MERGE_HEAD").trim()];
};
const run = (command) => command === "code"
  ? codeCommand({ task: "retry", config: config(), logger, flags: { card: "HU-7", retry: true, agentNote: "MARKER_FINDING" } })
  : testAuthorCommand({ config: config(), logger, flags: { card: "HU-7", retry: true, taskFile: join(repo, ".karajan/findings.md") }, deps: {
    resolveCardContext: async () => ({ huId: "HU-7", title: "merge", acceptanceTests: [{ content: "Then retry" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
    createAgent: () => ({ runTask: async (...args) => { contractsBeforeTester.push(read(CONTRACT)); put("tests/extra.test.js", "// MARKER_EXTRA\n"); return { ...await runTask(...args), provider: "agy" }; } }), runTestFiles: vi.fn(),
  } });

beforeEach(() => {
  exitBefore = process.exitCode; process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-contract-merge-"));
  put(".gitignore", ".karajan/\n"); put(TEST, BASE_TEST); put(OTHER, BASE_OTHER); put(LOG, "# MARKER_LOG\n");
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "init");
  setOriginMain();
  git("checkout", "-qb", "feature");
  commitOn("feature", { "src/feat.js": "// MARKER_FEAT\n" }, "feat");
  put(".karajan/findings.md", "MARKER_FINDING\n");
  record();
  contractsBeforeTester = [];
  logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } };
  runTask = vi.fn(async () => ({ ok: true, provider: "claude", output: "done", exitCode: 0 }));
  createAgent.mockReturnValue({ runTask: (...args) => { put("src/coder-output.js", `export const out = ${runTask.mock.calls.length + 1};\n`); return runTask(...args); } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.exitCode = exitBefore; vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

it.each(["test", "code"])("%s retry accepts a recorded test updated by a committed merge of main, keeps contract metadata, and logs it", async (command) => {
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT))).toMatchObject({
    card: "HU-7",
    ranBy: command === "code" ? "codex" : "agy",
    ...(command === "code" ? { red: "verified" } : {}),
    files: expect.arrayContaining([{ path: TEST, sha256: sha(MAIN_TEST) }]),
  });
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line) && /(?:base|main)/i.test(line))).toBe(true);
});

it.each(["test", "code"])("%s retry accepts a merged test when .gitattributes checks it out with CRLF", async (command) => {
  commitOn("main", { ".gitattributes": "*.test.js text eol=crlf\n" }, "crlf gitattributes");
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "sync gitattributes", "main");
  rmSync(join(repo, TEST));
  git("checkout", "--", TEST);
  record([{ path: TEST, sha256: sha(readFileSync(join(repo, TEST))) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  const diskAfter = readFileSync(join(repo, TEST));
  expect(diskAfter.includes(Buffer.from("\r\n"))).toBe(true);
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(diskAfter) });
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line) && /(?:base|main)/i.test(line))).toBe(true);
});

it.each(["test", "code"])("%s retry still accepts the merged test after a later commit touches only another file", async (command) => {
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  commitOn("feature", { "src/after.js": "// MARKER_OTHER_FILE\n" }, "later non-test commit");
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(MAIN_TEST) });
});

it.each(["test", "code"])("%s retry accepts a clean 3-way auto-merge when branch and main edited different lines of the test", async (command) => {
  const featTest = "// MARKER_TOP\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_FEAT_BOT\n";
  commitOn("feature", { [TEST]: featTest }, "feat test");
  record([{ path: TEST, sha256: sha(featTest) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main top"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  const merged = read(TEST);
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(merged) });
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line) && /(?:base|main)/i.test(line))).toBe(true);
});

it.each(["test", "code"])("%s retry accepts the merged test when the merge conflicted in another file but not in the test", async (command) => {
  commitOn("feature", { [LOG]: "# MARKER_LOG\nfeature\n" }, "feat log");
  setOriginMain(commitOn("main", { [LOG]: "# MARKER_LOG\nmain\n", [TEST]: MAIN_TEST }, "main log and test"));
  git("checkout", "-q", "feature");
  startMerge("main");
  put(LOG, "# MARKER_LOG\nfeature\nmain\n");
  git("add", LOG);
  git("commit", "--no-edit", "-q");
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(MAIN_TEST) });
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line) && /(?:base|main)/i.test(line))).toBe(true);
});

it.each(["test", "code"])("%s retry accepts a hand-resolved test conflict when the merge commit carries an approved verdict", async (command) => {
  const featTest = "// MARKER_FEAT_CONFLICT\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
  const resolved = "// MARKER_RESOLVED_CONFLICT\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
  commitOn("feature", { [TEST]: featTest }, "feat conflict");
  record([{ path: TEST, sha256: sha(featTest) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main conflict"));
  git("checkout", "-q", "feature");
  const parents = startMerge("main");
  put(TEST, resolved);
  git("add", TEST);
  await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", issues: [], merge: mergeBinding(parents) });
  git("commit", "--no-edit", "-q");
  const result = await run(command);
  expect(result.ok).toBe(true);
  expect(runTask).toHaveBeenCalled();
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(resolved) });
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line))).toBe(true);
});

async function setupUnapprovedConflict(verdictKind) {
  const featTest = "// MARKER_FEAT_CONFLICT\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
  const resolved = "// MARKER_RESOLVED_CONFLICT\nit('a', () => {\n  expect(1).toBe(1);\n});\n// MARKER_BOT\n";
  commitOn("feature", { [TEST]: featTest }, "feat conflict"); record([{ path: TEST, sha256: sha(featTest) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main conflict")); git("checkout", "-q", "feature");
  const parents = startMerge("main"); put(TEST, resolved); git("add", TEST);
  if (verdictKind === "rejected") await saveVerdict(repo, git("diff", "--cached"), { verdict: "rejected", reviewer: "codex", issues: [{ id: "R-1", severity: "high", file: TEST, line: 1, description: "MARKER_REJECTED" }], merge: mergeBinding(parents) });
  else if (verdictKind === "wrong-merge") await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", issues: [], merge: mergeBinding([...parents].reverse()) });
  git("commit", "--no-edit", "-q");
  return resolved;
}

it.each(["none", "rejected", "wrong-merge"])("code retry refuses a hand-resolved test conflict with %s verdict", async (verdictKind) => {
  await setupUnapprovedConflict(verdictKind);
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false, error: expect.stringContaining(TEST) }), 0, before]);
});

it.each(["none", "rejected", "wrong-merge"])("test retry does not rewrite the contract by itself for a hand-resolved test conflict with %s verdict; runs the tester naming the drifted file", async (verdictKind) => {
  const resolved = await setupUnapprovedConflict(verdictKind);
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt]).toEqual([true, [before], expect.stringContaining(TEST)]);
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ ranBy: "agy", files: expect.arrayContaining([{ path: TEST, sha256: sha(resolved) }]) });
});

const DRIFT_SCENARIOS = ["uncommitted-after-merge", "commit-before-merge", "commit-after-merge", "non-base-merge", "no-remote-base", "slipped-without-conflict"];
function setupDriftScenario(scenario) {
  if (scenario === "commit-before-merge") {
    commitOn("feature", { [TEST]: "// MARKER_ORDINARY_BEFORE\n" }, "feat test edit");
    setOriginMain(commitOn("main", { "src/up.js": "// MARKER_UP\n" }, "main up"));
    git("checkout", "-q", "feature"); git("merge", "--no-ff", "-qm", "merge main", "main");
  } else if (scenario === "non-base-merge") {
    git("checkout", "-qb", "side", "main"); commitOn("side", { [TEST]: "// MARKER_SIDE\n" }, "side test");
    git("checkout", "-q", "feature"); git("merge", "--no-ff", "-qm", "merge side", "side");
  } else if (scenario === "slipped-without-conflict") {
    setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test")); git("checkout", "-q", "feature");
    startMerge("main"); put(TEST, `${MAIN_TEST}// MARKER_SLIPPED\n`); git("add", TEST); git("commit", "--no-edit", "-q");
  } else {
    setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test")); git("checkout", "-q", "feature");
    git("merge", "--no-ff", "-qm", "merge main", "main");
    if (scenario === "uncommitted-after-merge") put(TEST, "// MARKER_DIRTY\n");
    if (scenario === "commit-after-merge") commitOn("feature", { [TEST]: "// MARKER_AFTER\n" }, "after merge");
    if (scenario === "no-remote-base") { git("update-ref", "-d", "refs/remotes/origin/main"); git("symbolic-ref", "-d", "refs/remotes/origin/HEAD"); }
  }
}

it.each(DRIFT_SCENARIOS)("code retry refuses %s naming the file and keeping the contract untouched", async (scenario) => {
  setupDriftScenario(scenario);
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false, error: expect.stringContaining(TEST) }), 0, before]);
});

it.each(DRIFT_SCENARIOS)("test retry does not rewrite the contract by itself for %s; runs the tester naming the drifted file", async (scenario) => {
  setupDriftScenario(scenario);
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt, JSON.parse(read(CONTRACT)).ranBy]).toEqual([true, [before], expect.stringContaining(TEST), "agy"]);
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
});

it("code retry is all-or-nothing when one of two drifted tests is from a base merge and the other is not", async () => {
  record([{ path: TEST, sha256: sha(BASE_TEST) }, { path: OTHER, sha256: sha(BASE_OTHER) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test")); git("checkout", "-q", "feature"); git("merge", "--no-ff", "-qm", "merge main", "main");
  put(OTHER, "// MARKER_OTHER_DIRTY\n");
  const before = read(CONTRACT);
  expect([await run("code"), runTask.mock.calls.length, read(CONTRACT)]).toEqual([expect.objectContaining({ ok: false, error: expect.stringContaining(OTHER) }), 0, before]);
});

it("test retry is all-or-nothing: does not absorb the merged test when another drifted; runs the tester naming both", async () => {
  record([{ path: TEST, sha256: sha(BASE_TEST) }, { path: OTHER, sha256: sha(BASE_OTHER) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test")); git("checkout", "-q", "feature"); git("merge", "--no-ff", "-qm", "merge main", "main");
  put(OTHER, "// MARKER_OTHER_DIRTY\n");
  const before = read(CONTRACT);
  const result = await run("test");
  expect([result.ok, contractsBeforeTester, runTask.mock.calls[0][0].prompt, JSON.parse(read(CONTRACT)).ranBy]).toEqual([true, [before], expect.stringContaining(TEST), "agy"]);
  expect(runTask.mock.calls[0][0].prompt).toContain(OTHER);
  expect(runTask.mock.calls[0][0].prompt).toMatch(/no copy/i);
});

it("code retry still refuses when the coder changes a merged contract test during its run", async () => {
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  runTask.mockImplementation(async () => { put(TEST, "// MARKER_CODER_EDIT\n"); return { ok: true, provider: "claude", output: "done", exitCode: 0 }; });
  const result = await run("code");
  expect(runTask).toHaveBeenCalled();
  expect(result).toMatchObject({ ok: false, contractDrift: [TEST] });
  expect(JSON.parse(read(CONTRACT)).files).toContainEqual({ path: TEST, sha256: sha(MAIN_TEST) });
});

it("followMergedContract takes a merged test even when a leaving path drifted for another reason, keeping the leaving entry as recorded", async () => {
  record([{ path: TEST, sha256: sha(BASE_TEST) }, { path: OTHER, sha256: sha(BASE_OTHER) }]);
  setOriginMain(commitOn("main", { [TEST]: MAIN_TEST }, "main test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");
  put(OTHER, "// MARKER_OTHER_DROPPED\n");
  const taken = await followMergedContract(repo, "HU-7", { base: "main", config: config(), leaving: [OTHER], logger });
  expect(taken).toEqual([TEST]);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([
    { path: TEST, sha256: sha(MAIN_TEST) },
    { path: OTHER, sha256: sha(BASE_OTHER) },
  ]);
  expect(loggedLines().some((line) => line.includes(TEST) && /merge/i.test(line) && /(?:base|main)/i.test(line))).toBe(true);
});

it("followMergedContract reads the subfolder's test when the project is in app/, ignoring a root file at the same path", async () => {
  const appDir = join(repo, "app");
  commitOn("main", { [`app/${TEST}`]: BASE_TEST }, "init app test");
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "sync app", "main");
  put(`app/${CONTRACT}`, JSON.stringify({ card: "HU-7", ranBy: "codex", red: "verified", files: [{ path: TEST, sha256: sha(BASE_TEST) }] }));
  setOriginMain(commitOn("main", { [`app/${TEST}`]: MAIN_TEST, [TEST]: "// MARKER_ROOT_OTHER\n" }, "main app test"));
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge main", "main");

  const taken = await followMergedContract(appDir, "HU-7", { base: "main", config: { ...config(), projectDir: appDir }, logger });
  expect(taken).toEqual([TEST]);
  expect(JSON.parse(read(`app/${CONTRACT}`)).files).toEqual([{ path: TEST, sha256: sha(MAIN_TEST) }]);
});
