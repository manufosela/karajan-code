// HU-6213: kj next, kj test and kj code print one line once naming kj harden --commit when seal-only files are pending,
// and pr-size + Sentinel ignore pending kj-written seal-only files while counting hand edits.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { resolveCardContext }, { codeCommand }, { testAuthorCommand }, { nextCommand }, { hardenCommand }, { branchSize, perCommitSize }, { PENDING_SEAL_FILE, UNSEALED_NOTICE, pendingSeal, recordPendingSeal, repoPrefix, unsealedNotice }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/prompts/card-context.js"),
  import("../../src/commands/code.js"), import("../../src/commands/test-author.js"),
  import("../../src/commands/next.js"), import("../../src/commands/harden.js"),
  import("../../src/commands/pr-size.js"), import("../../src/harden/pending-seal.js"),
]);

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const FETCH_OK = async () => ({ ok: true, json: async () => ({ versions: { [PKG_VERSION]: {} } }) });
const KJ_BIN = path.resolve(import.meta.dirname, "..", "..", "bin", "kj.js");
const POSTTOOLUSE = path.resolve(import.meta.dirname, "..", "..", "src", "harden", "sentinel", "posttooluse.mjs");
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(false).toBe(true); });\n";
const CARD = { huId: "HU-7", title: "MARKER_CARD", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }], external: false, tier: "trivial" };
const makeLines = (n, prefix = "const m") => `${Array.from({ length: n }, (_, i) => `${prefix}${i} = ${i};`).join("\n")}\n`;
const logLines = (logger) => [...logger.info.mock.calls, ...logger.warn.mock.calls].flat().flatMap((l) => String(l).split("\n"));

let root, dir, home, bin, logger, exitBefore;

const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const git = (...args) => gitIn(dir, ...args);

const makeConfig = () => ({
  projectDir: dir, coder: "claude",
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
  development: { methodology: "tdd" }, link: { session_count: false },
});
const writeCard = (n = 10) => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/card.js"), makeLines(n)); };
const plumbingCommit = (parent, msg) => git("commit-tree", git("write-tree").trim(), "-p", parent, "-m", msg).trim();
const runPostToolUse = () => spawnSync(process.execPath, [POSTTOOLUSE], {
  input: JSON.stringify({ session_id: "s-hu6213", tool_name: "Edit", tool_input: { file_path: path.join(dir, "src", "card.js") } }),
  encoding: "utf8", cwd: dir, timeout: 15_000,
  env: { ...isolatedGitEnv(), PATH: `${bin}${path.delimiter}${process.env.PATH}`, KARAJAN_HOME: home, CLAUDE_PROJECT_DIR: dir, KJ_NO_UPDATE_CHECK: "1" },
});

beforeEach(async () => {
  exitBefore = process.exitCode; process.exitCode = undefined; vi.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6213-cmd-")));
  dir = path.join(root, "repo"); home = path.join(root, "home"); bin = path.join(root, "bin");
  for (const d of [dir, home, bin]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nreviewer: codex\n");
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("ATRIL_USER_ROOT", path.join(root, "no-atril")); vi.stubGlobal("fetch", vi.fn(FETCH_OK));
  logger = createNoopLoggerWithContext();
  resolveCardContext.mockResolvedValue(CARD);
  createAgent.mockReturnValue({ runTask: vi.fn(async () => { fs.mkdirSync(path.join(dir, "src"), { recursive: true }); fs.writeFileSync(path.join(dir, "src/coder-output.js"), "export const out = 1;\n"); return { ok: true, output: "done", exitCode: 0, provider: "claude" }; }) });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "tester"); git("config", "user.email", "tester@example.com");
  fs.writeFileSync(path.join(dir, "package.json"), '{"name":"hu6213-cmd","private":true,"devDependencies":{"vitest":"^4"},"scripts":{"test":"vitest run"}}\n');
  git("add", "package.json"); git("commit", "-qm", "chore: seed"); git("checkout", "-qb", "chore/kj-contract");
  await hardenCommand({ projectDir: dir, profile: "standard", guidelines: false, fetchFn: FETCH_OK, contractReview: async () => ({ status: "unavailable" }), logger });
  git("branch", "-f", "main", "HEAD"); git("checkout", "-qb", "feat/HU-7-marker");
  logger = createNoopLoggerWithContext();
});

afterEach(() => { process.exitCode = exitBefore; vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(root, { recursive: true, force: true }); });

describe("HU-6213: unsealed notice in kj next, kj test and kj code", () => {
  it("kj next prints one line once naming kj harden --commit and goes on", async () => {
    const out = [];
    const res = await nextCommand({ config: { projectDir: dir }, flags: { card: "HU-7", base: "main" }, log: (line) => out.push(line) });
    const noticeLines = out.flatMap((l) => String(l).split("\n")).filter((l) => l.includes("kj harden --commit"));
    expect(res.step).toBe("test");
    expect(noticeLines).toHaveLength(1);
    expect(noticeLines[0]).toMatch(/seal/i);
    expect(fs.existsSync(path.join(dir, PENDING_SEAL_FILE))).toBe(true);
    expect(unsealedNotice(dir)).toBe(UNSEALED_NOTICE);
    expect(pendingSeal(dir)).toContain(".github/workflows/kj-quality.yml");
    fs.rmSync(path.join(dir, PENDING_SEAL_FILE));
    expect(unsealedNotice(dir)).toBeNull();
    expect(recordPendingSeal(dir, [".github/workflows/kj-quality.yml", "src/card.js"])).toEqual([".github/workflows/kj-quality.yml"]);
  });

  it("kj test prints one line once naming kj harden --commit and runs without starting a real agent", async () => {
    const testerAgent = {
      runTask: vi.fn(async () => {
        fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
        fs.writeFileSync(path.join(dir, "tests/feature.test.js"), TEST_BODY);
        return { ok: true, output: "done", exitCode: 0, provider: "agy" };
      }),
    };
    const deps = {
      resolveCardContext: vi.fn(async () => CARD), assertAgentsAvailable: vi.fn(), createAgent: vi.fn(() => testerAgent),
      resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(),
      runTestFiles: vi.fn(({ args, cwd }) => {
        const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
        fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, "tests/feature.test.js"), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["fail"] }] }] }));
        return { exitCode: 1, output: "" };
      }),
    };
    const res = await testAuthorCommand({ config: makeConfig(), logger, flags: { card: "HU-7", base: "main" }, deps });
    const noticeLines = logLines(logger).filter((l) => l.includes("kj harden --commit"));
    expect(res).toMatchObject({ ok: true, card: "HU-7" });
    expect(noticeLines).toHaveLength(1);
    expect(noticeLines[0]).toMatch(/seal/i);
  });

  it("kj code prints one line once naming kj harden --commit and runs without starting a real agent", async () => {
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tests/feature.test.js"), TEST_BODY);
    fs.mkdirSync(path.join(dir, ".karajan/harness/test-contract"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan/harness/test-contract/HU-7.json"), JSON.stringify({
      card: "HU-7", tester: { provider: "agy", model: "gemini-3-pro", source: "solomon" }, ranBy: "agy",
      files: [{ path: "tests/feature.test.js", sha256: createHash("sha256").update(TEST_BODY).digest("hex") }],
      red: "verified", at: "2026-12-27T00:00:00.000Z",
    }));
    const res = await codeCommand({ task: "MARKER_TASK", config: makeConfig(), logger, flags: { card: "HU-7", base: "main", brief: true } });
    const noticeLines = logLines(logger).filter((l) => l.includes("kj harden --commit"));
    expect(res).toMatchObject({ ok: true, card: "HU-7" });
    expect(noticeLines).toHaveLength(1);
    expect(noticeLines[0]).toMatch(/seal/i);
  });
});

describe("HU-6213: pr-size and Sentinel leave out pending kj-written files and count hand edits", () => {
  it("counts only the 10-line card change in branchSize, perCommitSize and Sentinel, and counts a hand-edited hook", async () => {
    writeCard();
    expect(await branchSize({ projectDir: dir, base: "main" })).toMatchObject({ net: 10, codeNet: 10, testNet: 0 });
    expect(await perCommitSize({ projectDir: dir, base: "main" })).toMatchObject({ net: 10, codeNet: 10, testNet: 0 });

    const cleanSentinel = runPostToolUse();
    expect(cleanSentinel.status).toBe(0);
    expect(cleanSentinel.stdout).toBe("");

    fs.appendFileSync(path.join(dir, ".karajan/hooks/pre-commit"), makeLines(160, "# MARKER_HAND_EDIT_"));
    expect((await branchSize({ projectDir: dir, base: "main" })).codeNet).toBeGreaterThan(150);

    const editedSentinel = runPostToolUse();
    expect(editedSentinel.status).toBe(0);
    expect(JSON.parse(editedSentinel.stdout).hookSpecificOutput.additionalContext).toMatch(/karajan sentinel.*150|200/);
  });

  it("excludes untracked kj init files (.karajan/review-rules.md, coder-rules.md, atril.lock.json) until staged", async () => {
    writeCard();
    fs.writeFileSync(path.join(dir, ".karajan/review-rules.md"), makeLines(30, "# MARKER_R_"));
    fs.writeFileSync(path.join(dir, ".karajan/coder-rules.md"), makeLines(30, "# MARKER_C_"));
    fs.writeFileSync(path.join(dir, ".karajan/atril.lock.json"), `${JSON.stringify({ lock: Array.from({ length: 28 }, (_, i) => i) }, null, 2)}\n`);
    expect(await branchSize({ projectDir: dir, base: "main" })).toMatchObject({ net: 10, codeNet: 10, testNet: 0 });
    expect(await perCommitSize({ projectDir: dir, base: "main" })).toMatchObject({ net: 10, codeNet: 10, testNet: 0 });
    git("add", ".karajan/review-rules.md");
    expect((await branchSize({ projectDir: dir, base: "main" })).codeNet).toBe(40);
    expect((await perCommitSize({ projectDir: dir, base: "main" })).codeNet).toBe(40);
  });

  it("counts a seal-only file in branchSize when a branch commit changed it, a later commit put it back, and a pending change stays in the tree", async () => {
    const wfRel = ".github/workflows/kj-quality.yml";
    const wfBytes = fs.readFileSync(path.join(dir, wfRel));
    const expectedLines = wfBytes.toString("utf8").trimEnd().split("\n").length;
    git("add", wfRel);
    const c1 = plumbingCommit("HEAD", "chore: seed add seal");
    git("reset", "--soft", c1);
    git("rm", "-qf", wfRel);
    git("reset", "--soft", plumbingCommit(c1, "chore: seed revert seal"));
    fs.writeFileSync(path.join(dir, wfRel), wfBytes);

    expect(pendingSeal(dir)).toContain(wfRel);
    expect(await branchSize({ projectDir: dir, base: "main" })).toMatchObject({ net: expectedLines, codeNet: expectedLines, testNet: 0 });
  });

  const setupSubfolder = (seedLines = 0) => {
    const mono = path.join(root, "mono"), app = path.join(mono, "app"), wfRel = ".github/workflows/kj-quality.yml", wfPath = path.join(app, wfRel);
    fs.mkdirSync(path.join(app, ".github/workflows"), { recursive: true });
    gitIn(mono, "init", "-q", "-b", "main");
    gitIn(mono, "config", "user.name", "tester"); gitIn(mono, "config", "user.email", "tester@example.com");
    gitIn(mono, "commit", "--allow-empty", "-qm", "chore: seed");
    if (seedLines) { fs.writeFileSync(wfPath, makeLines(seedLines, "# MARKER_SEED_")); gitIn(mono, "add", "."); gitIn(mono, "commit", "-qm", "chore: track seal"); }
    return { mono, app, wfRel, wfPath };
  };

  it("excludes an untracked recorded seal-only file from branchSize when projectDir is a subfolder", async () => {
    const { mono, app, wfRel, wfPath } = setupSubfolder();
    fs.writeFileSync(wfPath, makeLines(5, "# MARKER_MONO_"));
    recordPendingSeal(app, [wfRel]);
    expect(repoPrefix(mono)).toBe("");
    expect(repoPrefix(app)).toBe("app/");
    expect(await branchSize({ projectDir: app })).toMatchObject({ net: 0, codeNet: 0, testNet: 0 });
  });

  it.each([false, true])("excludes a tracked rewritten seal-only file from branchSize in a subfolder (diff.relative=%s)", async (diffRelative) => {
    const { mono, app, wfRel, wfPath } = setupSubfolder(2);
    if (diffRelative) gitIn(mono, "config", "diff.relative", "true");
    fs.writeFileSync(wfPath, makeLines(6, "# MARKER_SEAL_"));
    recordPendingSeal(app, [wfRel]);
    expect(await branchSize({ projectDir: app })).toMatchObject({ net: 0, codeNet: 0, testNet: 0 });
  });

  it.each([false, true])("counts a tracked seal-only file when a branch commit changed it before rewrite (diff.relative=%s)", async (diffRelative) => {
    const { mono, app, wfRel, wfPath } = setupSubfolder(2);
    gitIn(mono, "checkout", "-qb", "feat/HU-7-sub");
    fs.writeFileSync(wfPath, makeLines(5, "# MARKER_BRANCH_"));
    gitIn(mono, "add", "."); gitIn(mono, "commit", "-qm", "feat: edit seal");
    if (diffRelative) gitIn(mono, "config", "diff.relative", "true");
    fs.writeFileSync(wfPath, makeLines(8, "# MARKER_SEAL_"));
    recordPendingSeal(app, [wfRel]);
    expect((await branchSize({ projectDir: app })).net).toBeGreaterThan(0);
  });
});
