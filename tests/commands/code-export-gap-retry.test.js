// HU-5953 (ADR 0090): with a tester contract, kj code notices new JS/TS exports (parsed with
// @babel/parser, never from comments or strings) that no test file names, and hands that recorded
// gap to kj test --card <id> --retry without a rejected review until every export is covered.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "coder prompt") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");

const CARD_ID = "HU-9";
const MATH_SRC = "export function addNumbers(a, b) { return a + b; }\nexport function legacyMultiply(a, b) { return a * b; }\n";
const MATH_TEST = "import { expect, it } from \"vitest\";\nimport { addNumbers } from \"../src/math.js\";\nit(\"adds\", () => { expect(addNumbers(1, 2)).toBe(3); });\n";
const CARD = {
  huId: CARD_ID,
  title: "Export gap handoff",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given kj code with a tester contract, Then uncovered exports reach the tester" }],
};

let repo, exitBefore, logger;

const sha = (body) => createHash("sha256").update(body).digest("hex");
const put = (rel, body) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), body); };
const read = (rel) => readFileSync(join(repo, rel), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8", env: isolatedGitEnv() });
const config = () => ({
  projectDir: repo, coder: "claude", development: { methodology: "tdd" },
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
});
const recordContract = (files = [{ path: "tests/math.test.js", sha256: sha(MATH_TEST) }]) =>
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy", red: "verified", files, at: "2026-01-01T00:00:00.000Z",
  }));
const coderRuns = (fn) => createAgent.mockReturnValue({
  runTask: vi.fn(async () => { fn(); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }),
});
const runCode = (act, { withContract = true, flags = { card: CARD_ID }, task = "implement feature" } = {}) => {
  if (withContract) { recordContract(); resolveCardContext.mockResolvedValueOnce(CARD); }
  coderRuns(act);
  return codeCommand({ task, config: config(), logger, flags });
};
const writeFailReport = (args, cwd) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
  const paths = args.filter((a) => /\.test\.[jt]sx?$/.test(a));
  writeFileSync(out, JSON.stringify({
    testResults: paths.map((p) => ({ name: join(cwd, p), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] })),
  }));
};
const makeTesterDeps = (act, prompts = [], { ok = true, error } = {}) => ({
  resolveCardContext: vi.fn(async () => CARD),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({
    runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); act(); return { ok, error, output: ok ? "done" : "", exitCode: ok ? 0 : 1, provider: "agy" }; }),
  })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles: vi.fn(({ args, cwd }) => {
    if (args.some((a) => a.startsWith("--outputFile="))) writeFailReport(args, cwd);
    return { exitCode: 1, output: "" };
  }),
  takeCard: vi.fn(),
});
const retryTester = (deps) => testAuthorCommand({ config: config(), logger, flags: { card: CARD_ID, retry: true }, deps });
const noticeText = () => [...logger.info.mock.calls.flat(), ...logger.warn.mock.calls.flat()].join("\n");

beforeEach(() => {
  vi.clearAllMocks();
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  logger = { ...createNoopLoggerWithContext(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  repo = mkdtempSync(join(tmpdir(), "kj-code-export-gap-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/math.js", MATH_SRC);
  put("tests/math.test.js", MATH_TEST);
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", `fix/${CARD_ID}-export-gap`);
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj code export gap handoff to kj test --retry (HU-5953)", () => {
  it("succeeds and names new uncovered JS exports and kj test --card <id> --retry while ignoring pre-existing and local names", async () => {
    const result = await runCode(() => {
      put("src/math.js", `${MATH_SRC}export function formatGap(v) { return String(v); }\n`);
      put("src/extra.js", "export const extraFlag = \"MARKER_EXTRA_FLAG\";\nexport class ExtraStore {}\nconst internalHidden = 1;\nexport { internalHidden as aliasedExport };\n");
    });

    const notice = noticeText();
    expect(result.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("formatGap");
    expect(notice).toContain("extraFlag");
    expect(notice).toContain("ExtraStore");
    expect(notice).toContain("aliasedExport");
    expect(notice).not.toContain("addNumbers");
    expect(notice).not.toContain("legacyMultiply");
    expect(notice).not.toContain("internalHidden");
  });

  it("reads TypeScript exports with @babel/parser, ignores comments and strings in TS, and hands them to kj test --retry", async () => {
    const codeResult = await runCode(() => {
      put("src/typed.ts", [
        "// export function fakeTsLineComment(x: string): string { return x; }",
        "/* export const fakeTsBlockComment: number = 1; */",
        "const tsSample: string = \"export function fakeTsString(v: number): number { return v; }\";",
        "const tsTemplate: string = `export class FakeTsTemplate {}`;",
        "export function parseTypedRecord<T>(input: T, tag: string): string { return `${tag}:${String(input)}:${tsSample}:${tsTemplate}`; }",
        "export const typedMarker: string = \"MARKER_TYPED_EXPORT\";",
      ].join("\n"));
    });

    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("parseTypedRecord");
    expect(notice).toContain("typedMarker");
    expect(notice).not.toContain("fakeTsLineComment");
    expect(notice).not.toContain("fakeTsBlockComment");
    expect(notice).not.toContain("fakeTsString");
    expect(notice).not.toContain("FakeTsTemplate");

    const prompts = [];
    const deps = makeTesterDeps(() => {
      put("tests/typed.test.ts", "import { expect, it } from \"vitest\";\nimport { parseTypedRecord, typedMarker } from \"../src/typed.ts\";\nit(\"parses\", () => { expect(parseTypedRecord(1, typedMarker)).toContain(\"1\"); });\n");
    }, prompts);
    const retryResult = await retryTester(deps);

    expect(retryResult).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("parseTypedRecord");
    expect(prompts[0]).toContain("typedMarker");
    expect(prompts[0]).not.toContain("fakeTsLineComment");
    expect(prompts[0]).not.toContain("fakeTsString");
  });

  it("ignores fake exports inside JS comments and strings and records no gap", async () => {
    const codeResult = await runCode(() => {
      put("src/notes.js", [
        "// export function fakeLineComment() {}",
        "/* export const fakeBlockComment = 1; */",
        "const a = \"export function fakeDoubleString() {}\";",
        "const b = 'export const fakeSingleString = 2;';",
        "const c = `export class FakeTemplate {}`;",
        "function localOnly() { return [a, b, c].join(\"MARKER_NOTES\"); }",
      ].join("\n"));
    });

    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
    expect(notice).not.toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).not.toContain("fakeLineComment");
    expect(notice).not.toContain("fakeBlockComment");
    expect(notice).not.toContain("fakeDoubleString");
    expect(notice).not.toContain("fakeSingleString");
    expect(notice).not.toContain("FakeTemplate");

    const deps = makeTesterDeps(() => {});
    const retryResult = await retryTester(deps);
    expect(retryResult.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(deps.createAgent).not.toHaveBeenCalled();
  });

  it("does not report new exports already named by a contract test or another test file", async () => {
    const mathTestWithExtra = "import { expect, it } from \"vitest\";\nimport { addNumbers, coveredInContract } from \"../src/math.js\";\nit(\"covers\", () => { expect(addNumbers(1, 2) + coveredInContract()).toBe(4); });\n";
    const otherTest = "import { expect, it } from \"vitest\";\nimport { coveredElsewhere } from \"../src/math.js\";\nit(\"elsewhere\", () => { expect(coveredElsewhere()).toBe(2); });\n";
    git("checkout", "-q", "main");
    put("tests/math.test.js", mathTestWithExtra);
    put("tests/other.test.js", otherTest);
    git("add", "tests/math.test.js", "tests/other.test.js");
    git("commit", "-q", "-m", "add covering tests");
    git("checkout", "-q", "-B", `fix/${CARD_ID}-export-gap`);

    recordContract([{ path: "tests/math.test.js", sha256: sha(mathTestWithExtra) }]);
    resolveCardContext.mockResolvedValueOnce(CARD);
    coderRuns(() => {
      put("src/math.js", `${MATH_SRC}export function coveredInContract() { return 1; }\nexport function coveredElsewhere() { return 2; }\n`);
    });

    const codeResult = await codeCommand({ task: "add covered helpers", config: config(), logger, flags: { card: CARD_ID } });
    const notice = noticeText();

    expect(codeResult.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(notice).not.toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).not.toContain("coveredInContract");
    expect(notice).not.toContain("coveredElsewhere");
  });

  it("does not emit the tester-retry gap notice when kj code runs without a tester contract", async () => {
    const result = await runCode(() => {
      put("src/free.js", "export function uncoveredFreeExport() { return \"MARKER_FREE\"; }\n");
    }, { withContract: false, flags: {} });

    const notice = noticeText();
    expect(result.ok).toBe(true);
    expect(process.exitCode).toBeUndefined();
    expect(notice).not.toContain("--retry");
  });

  it("runs kj test --retry without a rejected review, narrows the gap to still-uncovered exports, and clears it once none remain", async () => {
    const codeResult = await runCode(() => {
      put("src/extra.js", "export function formatGap(v) { return `MARKER_GAP_${v}`; }\nexport function renderBadge(v) { return `MARKER_BADGE_${v}`; }\n");
    });
    expect(codeResult.ok).toBe(true);
    expect(noticeText()).toContain("formatGap");
    expect(noticeText()).toContain("renderBadge");

    const prompts1 = [];
    const deps1 = makeTesterDeps(() => {
      put("tests/gap.test.js", "import { expect, it } from \"vitest\";\nimport { formatGap } from \"../src/extra.js\";\nit(\"gap\", () => { expect(formatGap(1)).toBe(\"MARKER_GAP_1\"); });\n");
    }, prompts1);
    const retry1 = await retryTester(deps1);

    expect(retry1).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(process.exitCode).toBeUndefined();
    expect(prompts1).toHaveLength(1);
    expect(prompts1[0]).toContain("formatGap");
    expect(prompts1[0]).toContain("renderBadge");
    expect(read("src/extra.js")).toContain("renderBadge");

    const prompts2 = [];
    const deps2 = makeTesterDeps(() => {
      put("tests/badge.test.js", "import { expect, it } from \"vitest\";\nimport { renderBadge } from \"../src/extra.js\";\nit(\"badge\", () => { expect(renderBadge(2)).toBe(\"MARKER_BADGE_2\"); });\n");
    }, prompts2);
    const retry2 = await retryTester(deps2);

    expect(retry2).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(retry2.files.map((f) => f.path)).toEqual(["tests/badge.test.js", "tests/gap.test.js", "tests/math.test.js"]);
    expect(process.exitCode).toBeUndefined();
    expect(prompts2).toHaveLength(1);
    expect(prompts2[0]).toContain("renderBadge");
    expect(prompts2[0]).not.toContain("formatGap");

    const deps3 = makeTesterDeps(() => {});
    const retry3 = await retryTester(deps3);

    expect(retry3.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(deps3.createAgent).not.toHaveBeenCalled();
  });

  it("keeps the recorded gap when a tester retry fails before recording", async () => {
    const codeResult = await runCode(() => {
      put("src/extra.js", "export function formatGap(v) { return `MARKER_KEEP_${v}`; }\n");
    });
    expect(codeResult.ok).toBe(true);

    const failedDeps = makeTesterDeps(() => {}, [], { ok: false, error: "MARKER_TESTER_FAILED" });
    const failedRetry = await retryTester(failedDeps);

    expect(failedRetry.ok).toBe(false);
    expect(failedDeps.createAgent).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    const prompts = [];
    const recoveryDeps = makeTesterDeps(() => {
      put("tests/gap.test.js", "import { expect, it } from \"vitest\";\nimport { formatGap } from \"../src/extra.js\";\nit(\"gap\", () => { expect(formatGap(1)).toBe(\"MARKER_KEEP_1\"); });\n");
    }, prompts);
    const recoveryRetry = await retryTester(recoveryDeps);

    expect(recoveryRetry).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("formatGap");
  });

  it("records runtime TS enum and namespace exports in the gap while ignoring type-only exports", async () => {
    const codeResult = await runCode(() => put("src/runtime.ts", "export enum Status { Ready, Done }\nexport namespace Tools { export const x = 1; }\nexport type TypeOnlyAlias = string;\nexport interface TypeOnlyShape {}\nexport declare const ambientOnlyValue: number;\n"));
    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("Status");
    expect(notice).toContain("Tools");
    expect(notice).not.toMatch(/TypeOnlyAlias|TypeOnlyShape|ambientOnlyValue/);

    const prompts = [];
    const retryResult = await retryTester(makeTesterDeps(() => put("tests/runtime.test.ts", "import { expect, it } from \"vitest\";\nimport { Status, Tools } from \"../src/runtime.ts\";\nit(\"rt\", () => { expect(Status.Ready + Tools.x).toBe(1); });\n"), prompts));
    expect(retryResult).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts[0]).toContain("Status");
    expect(prompts[0]).toContain("Tools");
    expect(prompts[0]).not.toMatch(/TypeOnlyAlias|TypeOnlyShape|ambientOnlyValue/);
  });

  it("records a default export referencing a local binding in the gap like a default-exported function", async () => {
    const codeResult = await runCode(() => {
      put("src/default-ref.js", "const formatGap = () => 1;\nexport default formatGap;\n");
      put("src/default-fn.js", "export default function namedDefaultFn() { return 1; }\n");
    });
    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("formatGap");
    expect(notice).toContain("namedDefaultFn");

    const prompts = [];
    const retryResult = await retryTester(makeTesterDeps(() => put("tests/default-ref.test.js", "import { expect, it } from \"vitest\";\nimport formatGap from \"../src/default-ref.js\";\nimport namedDefaultFn from \"../src/default-fn.js\";\nit(\"def\", () => { expect(formatGap() + namedDefaultFn()).toBe(2); });\n"), prompts));
    expect(retryResult).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts[0]).toContain("formatGap");
    expect(prompts[0]).toContain("namedDefaultFn");
  });

  it("records a named export aliased to default in the gap like export default", async () => {
    const codeResult = await runCode(() => {
      put("src/gap-alias.js", "const formatGap = () => 1;\nexport { formatGap as default };\n");
    });
    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("formatGap");
    expect(notice).not.toMatch(/\bdefault\b/);

    const prompts = [];
    const retryResult = await retryTester(makeTesterDeps(() => put("tests/gap-alias.test.js", "import { expect, it } from \"vitest\";\nimport formatGap from \"../src/gap-alias.js\";\nit(\"alias\", () => { expect(formatGap()).toBe(1); });\n"), prompts));
    expect(retryResult).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts[0]).toContain("formatGap");
  });

  it("ignores local TS interface and type alias bindings re-exported via an export list", async () => {
    const codeResult = await runCode(() => put("src/geom.ts", "interface Shape { x: number }; type Label = string; export const area = 1; export { Shape, Label };\n"));
    const notice = noticeText();
    expect(codeResult.ok).toBe(true);
    expect(notice).toContain(`kj test --card ${CARD_ID} --retry`);
    expect(notice).toContain("area");
    expect(notice).not.toMatch(/Shape|Label/);

    const prompts = [];
    const retryResult = await retryTester(makeTesterDeps(() => put("tests/geom.test.ts", "import { expect, it } from \"vitest\";\nimport { area } from \"../src/geom.ts\";\nit(\"area\", () => { expect(area).toBe(1); });\n"), prompts));
    expect(retryResult).toMatchObject({ ok: true, card: CARD_ID, red: "verified" });
    expect(prompts[0]).toContain("area");
    expect(prompts[0]).not.toMatch(/Shape|Label/);
  });
});
