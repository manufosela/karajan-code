// HU-6134: a tests_written card whose red is unverified because the tester's Go files do not build is
// pointed at the skeleton step; a card unverified for any other reason keeps the tester retry. The red
// is recorded by the real kj test over a mocked runner, so the contract holds whatever kj test records.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { nextCommand } from "../../src/commands/next.js";

const CARD_ID = "HU-6134";
const BRANCH = "feat/HU-6134-skeleton-next";
const PKG = "example.com/markerskel";
const GO_TEST = "feature_test.go";
const GO_TEST_BODY = "package markerskel\n\nimport \"testing\"\n\nfunc TestFeature(t *testing.T) {\n\tvar m MARKER_MISSING_TYPE\n\t_ = m\n}\n";
const GO_MOD = `module ${PKG}\n\ngo 1.22\n`;
const JS_TEST = "tests/feature.test.js";
const JS_TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_HOOK', () => { throw new Error(\"MARKER_HOOK_ERROR\"); });\n";
const NO_PR = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

const card = {
  huId: CARD_ID,
  title: "MARKER_CARD_TITLE",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC_1" }],
  external: false,
};

const config = (dir) => ({
  projectDir: dir,
  coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } },
  development: { methodology: "tdd" },
  link: { session_count: false },
});

let dir, logger, exitBefore;
const put = (rel, text) => { mkdirSync(join(dir, rel, ".."), { recursive: true }); writeFileSync(join(dir, rel), text); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const next = () => nextCommand({ config: { projectDir: dir }, flags: { card: CARD_ID, base: "main" }, log: () => {}, runGh: NO_PR });
const baseDeps = (written, runTestFiles) => ({
  resolveCardContext: vi.fn(async () => card),
  assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(written.path, written.body); return { ok: true, provider: "agy" }; }) })),
  resolveRagContext: vi.fn(async () => null),
  pinnedCommands: vi.fn(async () => ({})),
  runTestFiles,
  takeCard: vi.fn(),
});

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  vi.clearAllMocks();
  dir = realpathSync(mkdtempSync(join(tmpdir(), "kj-skeleton-next-")));
  logger = createNoopLoggerWithContext();
  git("init", "-q", "-b", "main");
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("kj next names the skeleton step (HU-6134 AC6)", () => {
  it("points a Go card whose tests do not build at kj code --card <id> --skeleton", async () => {
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    put("go.mod", GO_MOD);
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
    const buildFailed = [
      { Action: "output", Package: PKG, Output: `# ${PKG} [${PKG}]\n` },
      { Action: "output", Package: PKG, Output: "./feature_test.go:6:13: undefined: MARKER_MISSING_TYPE\n" },
      { Action: "output", Package: PKG, Output: `FAIL\t${PKG} [build failed]\n` },
      { Action: "fail", Package: PKG },
    ].map((event) => JSON.stringify(event)).join("\n");
    const deps = baseDeps({ path: GO_TEST, body: GO_TEST_BODY }, vi.fn(() => ({ exitCode: 1, output: buildFailed })));
    const recorded = await testAuthorCommand({ config: config(dir), logger, flags: { card: CARD_ID }, deps });
    expect(recorded.ok).toBe(true);
    expect(recorded.red).toBe("unverified");
    const step = await next();
    expect(step.state).toBe("tests_written");
    expect(step.step).toBe("skeleton");
    expect(step.command).toBe(`kj code --card ${CARD_ID} --skeleton`);
  });

  it("keeps the tester retry for a red unverified for a reason other than a build failure", async () => {
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
    const runTestFiles = vi.fn(({ args, cwd }) => {
      const report = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
      writeFileSync(report, JSON.stringify({
        testResults: [{ name: join(cwd, JS_TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["Error: MARKER_HOOK_ERROR"] }] }],
      }));
      return { exitCode: 1, output: "" };
    });
    const deps = baseDeps({ path: JS_TEST, body: JS_TEST_BODY }, runTestFiles);
    const recorded = await testAuthorCommand({ config: config(dir), logger, flags: { card: CARD_ID }, deps });
    expect(recorded.ok).toBe(true);
    expect(recorded.red).toBe("unverified");
    const step = await next();
    expect(step.state).toBe("tests_written");
    expect(step.command).toContain(`kj test --card ${CARD_ID}`);
    expect(step.command).not.toContain("--skeleton");
  });
});