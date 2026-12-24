import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { cycleCode, DISPUTE_RULE } from "../../src/hu/card-cycle-steps.js";
import { atHead } from "../../src/hu/card-cycle.js";
import { requestedFiles, requestNote, takeTestRequests, testRequestsIn } from "../../src/hu/card-cycle-test-requests.js";
import { appendCardEvent } from "../../src/hu/card-events.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })) }));

const [{ createAgent }, { testAuthorCommand }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/test-author.js"), import("../../src/commands/code.js"),
]);
const CARD = "HU-6026";
const SRC = "src/feature.js";
const CONTRACT = "tests/card.test.js";
const EXISTING = "tests/existing.test.js";
const BASE_TEST = "import { expect, it } from 'vitest';\nit('MARKER_EXISTING', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n";
const CONTRACT_TEST = "import { expect, it } from 'vitest';\nit('MARKER_CONTRACT', () => { expect(false).toBe(true); });\n";
const SOURCE = "export const MARKER_VALUE = 'BASE';\n";
const CHANGED_SOURCE = "export const MARKER_VALUE = 'CHANGED';\n";
let dir, plans, oldCwd, oldPlans, oldExit, logger;
const put = (file, body) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
const read = (file) => fs.readFileSync(path.join(dir, file), "utf8");
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
const patchNamedIn = (value) => JSON.stringify(value).match(/\.karajan\/[^\s"\\]+/g)?.find((p) => p.endsWith(".patch"));
const config = () => ({ projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false }, roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } } });

beforeEach(async () => {
  vi.clearAllMocks();
  [oldCwd, oldPlans, oldExit] = [process.cwd(), process.env.KJ_PLANS_DIR, process.exitCode];
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-handoff-")));
  plans = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-handoff-plans-")));
  process.env.KJ_PLANS_DIR = plans;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, SOURCE);
  put(EXISTING, BASE_TEST);
  put("tests/helpers/data.js", "export const MARKER_HELPER = 'BEFORE';\n");
  put("tests/fixtures/data.json", '{"value":"MARKER_BEFORE"}\n');
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6026-test-handoff");
  process.chdir(dir);
  await savePlan(dir, { planId: "p-6026", version: 2, hus: [{ id: "hu_6026", short_id: CARD, title: "MARKER_HANDOFF", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  put(CONTRACT, CONTRACT_TEST);
  put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini", files: [{ path: CONTRACT, sha256: createHash("sha256").update(CONTRACT_TEST).digest("hex") }], red: "verified", at: "2026-12-20T00:00:00.000Z" }));
});
afterEach(() => {
  process.chdir(oldCwd); process.exitCode = oldExit;
  if (oldPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = oldPlans;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plans, { recursive: true, force: true });
});

const runCycle = async (change, output = "done") => {
  let prompt = "";
  const launch = vi.fn(async ({ command }) => {
    if (command === `kj test --card ${CARD} --retry --cycle`) {
      await testAuthorCommand({ config: config(), logger, flags: { card: CARD, retry: true, cycle: true }, deps: {
        assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
        createAgent: vi.fn(() => ({ runTask: vi.fn(async ({ prompt: text }) => { prompt = text; return { ok: false, error: "MARKER_TESTER_CAPTURED", provider: "gemini" }; }) })),
        launch: vi.fn(async () => ({ ok: true })),
      } });
    }
    return { ok: true };
  });
  const result = await cycleCode({ config: config(), flags: { card: CARD, cycle: true }, deps: { launch }, run: async () => { put(SRC, CHANGED_SOURCE); change(); return { ok: true, output, ranBy: "claude" }; } });
  return { result, launch, prompt };
};

describe("HU-6026: coder test changes go to the tester", () => {
  it("keeps the complete large edit in an applicable patch while truncating the tester findings", async () => {
    const edited = `${BASE_TEST}// MARKER_LARGE_START\n${"x".repeat(25000)}\n// MARKER_LARGE_END\n`;
    const { launch, prompt } = await runCycle(() => put(EXISTING, edited));
    const patch = patchNamedIn(prompt);
    expect(launch.mock.calls[0]?.[0].command).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(patch).toBeDefined();
    expect(prompt).toContain(patch);
    expect(prompt).toContain("MARKER_LARGE_START");
    expect(prompt).not.toContain("MARKER_LARGE_END");
    expect(read(EXISTING)).toBe(BASE_TEST);
    git("apply", path.join(dir, patch));
    expect(read(EXISTING)).toBe(edited);
  });

  it.each(["binary fixture", "deleted test"])("keeps an applicable patch for a %s", async (kind) => {
    const file = kind === "binary fixture" ? "tests/fixtures/data.bin" : EXISTING;
    const before = Buffer.from([0, 1, 2, 3]);
    const after = Buffer.from([0, 4, 5, 6, 0]);
    if (kind === "binary fixture") { put(file, before); git("add", file); git("commit", "-qm", "fixture"); }
    const { prompt } = await runCycle(() => kind === "binary fixture" ? put(file, after) : fs.unlinkSync(path.join(dir, file)));
    const patch = patchNamedIn(prompt);
    expect(patch).toBeDefined();
    expect(prompt).toContain(file);
    expect(fs.existsSync(path.join(dir, file))).toBe(true);
    if (kind === "binary fixture") expect(fs.readFileSync(path.join(dir, file))).toEqual(before);
    git("apply", path.join(dir, patch));
    if (kind === "binary fixture") expect(fs.readFileSync(path.join(dir, file))).toEqual(after);
    else expect(fs.existsSync(path.join(dir, file))).toBe(false);
  });

  it("preserves separate patches for two coder rounds", () => {
    put(EXISTING, `${BASE_TEST}// MARKER_FIRST\n`);
    const first = takeTestRequests({ projectDir: dir, cardId: CARD, changed: [EXISTING], output: "done" });
    const firstPatch = patchNamedIn(first.request);
    expect(firstPatch).toBeDefined();
    const firstBytes = fs.readFileSync(path.join(dir, firstPatch));
    put(EXISTING, `${BASE_TEST}// MARKER_SECOND\n`);
    const second = takeTestRequests({ projectDir: dir, cardId: CARD, changed: [EXISTING], output: "done" });
    const secondPatch = patchNamedIn(second.request);
    expect(secondPatch).toBeDefined();
    expect(secondPatch).not.toBe(firstPatch);
    expect(fs.readFileSync(path.join(dir, firstPatch))).toEqual(firstBytes);
    git("apply", path.join(dir, firstPatch));
    expect(read(EXISTING)).toContain("MARKER_FIRST");
    git("apply", "--reverse", path.join(dir, firstPatch));
    git("apply", path.join(dir, secondPatch));
    expect(read(EXISTING)).toContain("MARKER_SECOND");
  });

  it("stops without restoring the tree or index when patch storage cannot be written", async () => {
    put(EXISTING, `${BASE_TEST}// MARKER_PROBE\n`);
    const probe = takeTestRequests({ projectDir: dir, cardId: CARD, changed: [EXISTING], output: "done" });
    const patch = patchNamedIn(probe.request);
    expect(patch).toBeDefined();
    const folder = path.dirname(path.join(dir, patch));
    expect(folder).not.toBe(path.join(dir, ".karajan"));
    fs.rmSync(folder, { recursive: true, force: true });
    fs.writeFileSync(folder, "MARKER_BLOCKED");
    const edited = `${BASE_TEST}// MARKER_UNSAVED\n`;
    const { result, launch } = await runCycle(() => { put(EXISTING, edited); git("add", EXISTING); });
    expect(result.cycle.stop).toBe("anomaly");
    expect(result.cycle.reason).toMatch(/patch/i);
    expect(launch).not.toHaveBeenCalled();
    expect(read(EXISTING)).toBe(edited);
    expect(git("show", `:${EXISTING}`)).toBe(edited);
  });

  it.each(["staged", "unstaged", "staged deletion"])("stops without changing a coder-edited test with an earlier %s change", async (kind) => {
    const earlier = `${BASE_TEST}// MARKER_EARLIER\n`;
    if (kind === "staged deletion") git("rm", "-q", EXISTING);
    else {
      put(EXISTING, earlier);
      if (kind === "staged") git("add", EXISTING);
    }
    const edited = `${earlier}// MARKER_CODER_EDIT\n`;
    const indexBefore = git("ls-files", "--stage", "--", EXISTING);
    const { result, launch } = await runCycle(() => put(EXISTING, edited));
    expect(result.cycle.stop).toBe("anomaly");
    expect(result.cycle.reason).toContain(EXISTING);
    expect(result.cycle.reason).toMatch(/commit|set aside/i);
    expect(launch).not.toHaveBeenCalled();
    expect(read(EXISTING)).toBe(edited);
    expect(git("ls-files", "--stage", "--", EXISTING)).toBe(indexBefore);
  });

  it("restores neither test when the coder edits a clean test and an earlier changed test", async () => {
    const helper = "tests/helpers/data.js";
    const earlier = `${BASE_TEST}// MARKER_EARLIER\n`;
    const edited = `${earlier}// MARKER_CODER_EDIT\n`;
    const helperEdit = "export const MARKER_HELPER = 'CODER';\n";
    put(EXISTING, earlier);
    git("add", EXISTING);
    const indexBefore = git("ls-files", "--stage", "--", EXISTING, helper);
    const { result, launch } = await runCycle(() => { put(EXISTING, edited); put(helper, helperEdit); });
    expect(result.cycle.stop).toBe("anomaly");
    expect(result.cycle.reason).toContain(EXISTING);
    expect(result.cycle.reason).toMatch(/commit|set aside/i);
    expect(launch).not.toHaveBeenCalled();
    expect(read(EXISTING)).toBe(edited);
    expect(read(helper)).toBe(helperEdit);
    expect(git("ls-files", "--stage", "--", EXISTING, helper)).toBe(indexBefore);
  });

  it("continues when the coder does not touch an earlier changed test", async () => {
    const earlier = `${BASE_TEST}// MARKER_EARLIER\n`;
    put(EXISTING, earlier);
    const { result, launch } = await runCycle(() => {});
    expect(result.cycle.next).toBe("kj review --staged --cycle");
    expect(launch.mock.calls[0]?.[0].command).toBe("kj review --staged --cycle");
    expect(read(EXISTING)).toBe(earlier);
    expect(git("show", `:${EXISTING}`)).toBe(BASE_TEST);
  });

  it("reads the committed test at HEAD even when the working file changes", () => {
    put(EXISTING, `${BASE_TEST}// MARKER_WORKTREE\n`);
    expect(atHead(dir, EXISTING)).toBe(BASE_TEST);
    expect(atHead(dir, "tests/MARKER_NEW.test.js")).toBeNull();
  });

  it("extracts only complete test requests and trims their file and reason", () => {
    const output = JSON.stringify({ tests: [
      { file: ` ${EXISTING} `, why: " MARKER_REASON " },
      { file: EXISTING, why: " " }, { file: "", why: "MARKER_REASON" },
    ] });
    expect(testRequestsIn(output)).toEqual([{ file: EXISTING, why: "MARKER_REASON" }]);
    expect(testRequestsIn("MARKER_NO_REQUEST")).toEqual([]);
  });

  it("tells the coder to keep working without editing an existing test and end with a test request", () => {
    expect(DISPUTE_RULE).toMatch(/(?:never|do not|don't) edit[^\n]*test/i);
    expect(DISPUTE_RULE).toMatch(/(?:continue|go on|keep working)/i);
    expect(DISPUTE_RULE).toMatch(/(?:end|finish)[^\n]*(?:answer|response)/i);
    expect(DISPUTE_RULE).toContain('{"tests":[{"file":"<path>","why":"<why>"}]}');
  });

  it("reads the test request example given to the coder", () => {
    const example = DISPUTE_RULE.match(/\{"tests":\[\{"file":"<path>","why":"<why>"\}\]\}/)?.[0] ?? "";
    expect(testRequestsIn(example)).toEqual([{ file: "<path>", why: "<why>" }]);
  });

  it("reads a test request after the coder's prose answer", () => {
    const output = `MARKER_IMPLEMENTATION_DONE\n${JSON.stringify({ tests: [{ file: EXISTING, why: "MARKER_REASON" }] })}`;
    expect(testRequestsIn(output)).toEqual([{ file: EXISTING, why: "MARKER_REASON" }]);
  });

  it.each([
    ["unrelated JSON before", (request) => `MARKER_PROSE {"enabled":false}\n${request}`],
    ["an empty example before", (request) => `MARKER_EXAMPLE {"tests":[]}\n${request}`],
    ["unrelated JSON after", (request) => `MARKER_PROSE\n${request}\n{"enabled":false}`],
    ["a fenced request", (request) => `MARKER_PROSE\n\`\`\`json\n${request}\n\`\`\``],
    ["an earlier request", (request) => `{"tests":[{"file":"tests/old.test.js","why":"MARKER_OLD"}]}\n${request}`],
  ])("reads the last tests object with %s", (_label, answer) => {
    const request = JSON.stringify({ tests: [{ file: EXISTING, why: "MARKER_REASON" }] });
    expect(testRequestsIn(answer(request))).toEqual([{ file: EXISTING, why: "MARKER_REASON" }]);
  });

  it("keeps production code under src/test staged for review", async () => {
    const file = "src/test/red-check.js";
    put(file, "export const MARKER_RED = 'BEFORE';\n");
    git("add", file); git("commit", "-qm", "production file");
    const edited = "export const MARKER_RED = 'AFTER';\n";
    const { launch } = await runCycle(() => put(file, edited));
    expect(launch.mock.calls[0]?.[0].command).toBe("kj review --staged --cycle");
    expect(read(file)).toBe(edited);
    expect(git("show", `:${file}`)).toBe(edited);
  });

  it("holds back package tests and helpers under tests for the tester", async () => {
    const file = "packages/x/tests/a.test.js";
    const helper = "tests/helpers/data.js";
    put(file, BASE_TEST);
    git("add", file); git("commit", "-qm", "package test");
    const beforeHelper = read(helper);
    const { launch, prompt } = await runCycle(() => {
      put(file, `${BASE_TEST}// MARKER_PACKAGE_EDIT\n`);
      put(helper, "export const MARKER_HELPER = 'AFTER';\n");
    });
    expect(launch.mock.calls[0]?.[0].command).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(read(file)).toBe(BASE_TEST);
    expect(read(helper)).toBe(beforeHelper);
    expect(prompt).toContain(file);
    expect(prompt).toContain(helper);
  });

  it("takes staged existing test edits out of the coder's changes and preserves their diff", () => {
    put(EXISTING, `${BASE_TEST}// MARKER_STAGED_EDIT\n`);
    put(SRC, CHANGED_SOURCE);
    git("add", EXISTING, SRC);
    const result = takeTestRequests({ projectDir: dir, cardId: CARD, changed: [EXISTING, SRC], output: "done" });
    expect(result.kept).toEqual([SRC]);
    expect(result.request.files).toHaveLength(1);
    expect(result.request.files[0].file).toBe(EXISTING);
    expect(result.request.files[0].diff).toContain("MARKER_STAGED_EDIT");
    expect(read(EXISTING)).toBe(BASE_TEST);
    expect(git("diff", "--cached", "--", EXISTING)).toBe("");
    expect(read(SRC)).toBe(CHANGED_SOURCE);
  });

  it("takes an explicit request without requiring a test edit", () => {
    const output = JSON.stringify({ tests: [{ file: EXISTING, why: "MARKER_REASON" }] });
    expect(takeTestRequests({ projectDir: dir, cardId: CARD, changed: [SRC], output })).toEqual({
      kept: [SRC], request: { files: [], asked: [{ file: EXISTING, why: "MARKER_REASON" }] },
    });
    expect(takeTestRequests({ projectDir: dir, cardId: CARD, changed: [SRC], output: "done" })).toBeNull();
  });

  it("renders the latest hop's held edits and requests for the tester", () => {
    appendCardEvent(dir, CARD, { testRequest: { files: [], asked: [{ file: EXISTING, why: "MARKER_OLD" }] } });
    appendCardEvent(dir, CARD, { testRequest: { files: [{ file: EXISTING, diff: "+MARKER_DIFF" }], asked: [{ file: EXISTING, why: "MARKER_REASON" }] } });
    appendCardEvent(dir, CARD, { start: true });
    const note = requestNote(dir, CARD);
    expect(note).toContain(EXISTING);
    expect(note).toContain("MARKER_DIFF");
    expect(note).toContain("MARKER_REASON");
    expect(note).not.toContain("MARKER_OLD");
    expect(requestNote(dir, "HU-EMPTY")).toBeNull();
  });

  it("returns the distinct files in the latest pending coder request", () => {
    const helper = "tests/helpers/data.js";
    expect(requestedFiles(dir, CARD)).toEqual([]);
    appendCardEvent(dir, CARD, { testRequest: { files: [{ file: "tests/older.test.js", diff: "MARKER_OLD" }], asked: [] } });
    appendCardEvent(dir, CARD, { testRequest: { files: [{ file: EXISTING, diff: "MARKER_DELETED" }], asked: [{ file: EXISTING, why: "MARKER_REASON" }, { file: helper, why: "MARKER_HELPER" }] } });
    appendCardEvent(dir, CARD, { command: `kj test --card ${CARD} --retry --cycle`, outcome: "failed" });
    expect(requestedFiles(dir, CARD)).toEqual([EXISTING, helper]);
    expect(requestedFiles(dir, "HU-EMPTY")).toEqual([]);
  });

  it("clears requested files only after the tester completes its retry", () => {
    appendCardEvent(dir, CARD, { testRequest: { files: [{ file: EXISTING, diff: "MARKER_DELETED" }], asked: [] } });
    appendCardEvent(dir, CARD, { start: true, command: `kj test --card ${CARD} --retry --cycle` });
    expect(requestedFiles(dir, CARD)).toEqual([EXISTING]);
    appendCardEvent(dir, CARD, { command: `kj test --card ${CARD} --retry --cycle`, outcome: "ok" });
    expect(requestedFiles(dir, CARD)).toEqual([]);
  });

  it.each([
    ["retains assertions", EXISTING, `${BASE_TEST}// MARKER_CODER_EDIT\n`, "MARKER_CODER_EDIT"],
    ["removes an assertion", EXISTING, "import { expect, it } from 'vitest';\nit('MARKER_EXISTING', () => { expect(1).toBe(1); });\n", "expect(2).toBe(2)"],
    ["changes a helper", "tests/helpers/data.js", "export const MARKER_HELPER = 'AFTER';\n", "MARKER_HELPER"],
    ["changes a fixture", "tests/fixtures/data.json", '{"value":"MARKER_AFTER"}\n', "MARKER_AFTER"],
    ["deletes a test", EXISTING, null, "MARKER_EXISTING"],
  ])("routes an existing file when the coder %s", async (_label, file, body, marker) => {
    const before = read(file);
    const { launch, prompt } = await runCycle(() => body === null ? fs.unlinkSync(path.join(dir, file)) : put(file, body));
    expect(launch.mock.calls[0]?.[0].command).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(read(file)).toBe(before);
    expect(read(SRC)).toBe(CHANGED_SOURCE);
    expect(git("diff", "--cached", "--", file)).toBe("");
    expect(prompt).toContain(file);
    expect(prompt).toContain(marker);
    expect(prompt).toMatch(/diff|^[-+]/im);
  });

  it("sends the coder's explicit test request and reason to the tester", async () => {
    const why = "MARKER_REASON the retired behavior must change";
    const { launch, prompt } = await runCycle(() => {}, JSON.stringify({ tests: [{ file: EXISTING, why }] }));
    expect(launch.mock.calls[0]?.[0].command).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(read(EXISTING)).toBe(BASE_TEST);
    expect(read(SRC)).toBe(CHANGED_SOURCE);
    expect(prompt).toContain(EXISTING);
    expect(prompt).toContain(why);
  });

  it("keeps today's route for a newly created test outside the contract", async () => {
    const newTest = "tests/new.test.js";
    const { launch } = await runCycle(() => put(newTest, "it('MARKER_NEW', () => {});\n"));
    expect(launch.mock.calls[0]?.[0].command).toBe("kj review --staged --cycle");
    expect(git("diff", "--cached", "--name-only")).toContain(newTest);
  });

  it("leaves non-cycle kj code behavior unchanged when the coder edits an existing test", async () => {
    const edited = `${BASE_TEST}// MARKER_NONCYCLE\n`;
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => { put(SRC, CHANGED_SOURCE); put(EXISTING, edited); return { ok: true, exitCode: 0, output: "done", provider: "claude" }; }) }));
    const launch = vi.fn(async () => ({ ok: true }));
    await codeCommand({ task: null, config: config(), logger, flags: { card: CARD }, deps: { launch } });
    expect(read(EXISTING)).toBe(edited);
    expect(read(SRC)).toBe(CHANGED_SOURCE);
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(["removes an assertion", "deletes the test"])("hands off when the real cycle coder %s", async (change) => {
    const original = BASE_TEST;
    process.exitCode = 0;
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => {
      put(SRC, CHANGED_SOURCE);
      if (change === "deletes the test") fs.unlinkSync(path.join(dir, EXISTING));
      else put(EXISTING, original.replace("  expect(2).toBe(2);\n", ""));
      return { ok: true, exitCode: 0, output: "MARKER_CODER_REASON", provider: "claude" };
    }) }));
    const launch = vi.fn(async () => ({ ok: true }));
    await codeCommand({ task: null, config: config(), logger, flags: { card: CARD, cycle: true }, deps: { launch } });
    expect(launch.mock.calls[0]?.[0].command).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(read(EXISTING)).toBe(original);
    expect(read(SRC)).toBe(CHANGED_SOURCE);
  });

  it.each(["removes an assertion", "deletes the test"])("rejects when the non-cycle coder %s", async (change) => {
    const original = BASE_TEST;
    process.exitCode = 0;
    createAgent.mockImplementation(() => ({ runTask: vi.fn(async () => {
      put(SRC, CHANGED_SOURCE);
      if (change === "deletes the test") fs.unlinkSync(path.join(dir, EXISTING));
      else put(EXISTING, original.replace("  expect(2).toBe(2);\n", ""));
      return { ok: true, exitCode: 0, output: "MARKER_CODER_REASON", provider: "claude" };
    }) }));
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await codeCommand({ task: null, config: config(), logger, flags: { card: CARD }, deps: { launch } });
    expect(result.ok).toBe(false);
    expect(logger.error.mock.calls.flat().join("\n")).toContain("it weakened an existing test");
    expect(process.exitCode).toBe(1);
    expect(launch).not.toHaveBeenCalled();
  });
});
