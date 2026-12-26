// HU-5936, delivery 3 (ADR 0090): kj commit --card <id> --cycle runs as a cycle step, runs recorded tests, and routes next.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { CYCLE_COMMANDS } from "../../src/hu/card-cycle.js";
import { cycleReview, cycleSolomon } from "../../src/hu/card-cycle-rulings.js";
import { cycleCommit } from "../../src/hu/card-cycle-steps.js";
import { commitCommand } from "../../src/commands/commit.js";
import { runRecordedTests } from "../../src/commands/test-author.js";

const CARD = "HU-5936";
const BRANCH = "feat/HU-5936-commit";
const TEST = "tests/feature.test.js";
const PASS_TEST = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("MARKER_PASS", () => { assert.equal(1, 1); });\n';
const FAIL_TEST = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("MARKER_FAIL", () => { assert.equal(1, 2); });\n';
const ENV_KEYS = ["KJ_PLANS_DIR", "PATH", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];

let dir, bare, plansDir, binDir, ghModeFile, savedEnv, exit0, logs, warns;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const cfg = () => ({ projectDir: dir, coder: "claude", roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } } });
const roleFn = (agent = "codex", model = "MARKER_COMMITER_MODEL") => vi.fn(async () => ({ output: JSON.stringify({ header: "feat: MARKER_COMMIT", body: "" }), provider: agent, model }));
const mkLaunch = () => vi.fn(async () => ({ ok: true }));
const setGh = (mode) => fs.writeFileSync(ghModeFile, mode);
const writeContract = (body, stageIt = true) => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files: [{ path: TEST, sha256: sha256(body) }] }));
  if (stageIt) git("add", "--", TEST);
};
const stageApproved = async (content, extra = {}) => {
  put("src/a.js", content);
  git("add", "--", "src/a.js");
  await saveVerdict(dir, git("diff", "--cached"), { branch: BRANCH, verdict: "approved", reviewer: "codex", ...extra });
};

const runStep = async (marker, extra = {}) => { await stageApproved(marker); const launch = mkLaunch(); const res = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch, ...extra } }); return { res, ev: readCardEvents(dir, CARD).at(-1), launch }; };

beforeEach(async () => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  exit0 = process.exitCode;
  process.exitCode = 0;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-commit-")));
  bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-bare-")));
  plansDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-plans-")));
  binDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-bin-")));
  ghModeFile = path.join(binDir, "gh-mode");
  setGh("none");
  const ghBin = path.join(binDir, "gh");
  fs.writeFileSync(ghBin, `#!/bin/sh\nif [ "$1" = "pr" ] && [ "$2" = "view" ]; then\n  mode=$(cat "${ghModeFile}")\n  if [ "$mode" = "open" ]; then echo '{"state":"OPEN","number":42}'; exit 0; fi\n  if [ "$mode" = "err" ]; then echo "MARKER_GH_ERR" >&2; exit 1; fi\n  echo "no pull requests found for branch" >&2; exit 1\nfi\nexit 1\n`);
  fs.chmodSync(ghBin, 0o755);
  process.env.PATH = `${binDir}:${savedEnv.PATH ?? ""}`;
  process.env.KJ_PLANS_DIR = plansDir;

  git("init", "-q", "-b", "main");
  git("config", "user.name", "MARKER_AUTHOR");
  git("config", "user.email", "marker@example.com");
  git("init", "--bare", "-q", bare);
  git("remote", "add", "origin", bare);
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ type: "module", scripts: { test: "node --test" } }));
  put("src/a.js", "export const a = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "chore: base");
  git("push", "-q", "-u", "origin", "main");
  git("branch", "develop", "main");
  git("checkout", "-qb", BRANCH);
  await savePlan(dir, { planId: "p-5936", version: 2, hus: [{ id: "hu_5936", short_id: CARD, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  logs = [];
  warns = [];
  vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
  vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
});

afterEach(() => {
  process.exitCode = exit0;
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  for (const d of [dir, bare, plansDir, binDir]) fs.rmSync(d, { recursive: true, force: true });
});

describe("card-cycle commit step and post-commit routing (HU-5936)", () => {
  it("review and solomon approvals launch kj commit --card <id> --cycle with --base and write no done stop", async () => {
    appendCardEvent(dir, CARD, { command: CYCLE_COMMANDS.test(CARD), agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified", base: "develop" });
    await stageApproved("// MARKER_REV\n");
    const [lRev, lSol] = [mkLaunch(), mkLaunch()];
    const rRev = await cycleReview({ config: cfg(), cardId: CARD, deps: { launch: lRev }, run: async () => ({ verdict: "approved", reviewer: "codex", model: "gpt-5.3-codex" }) });
    const rSol = await cycleSolomon({ config: cfg(), flags: {}, cardId: CARD, deps: { launch: lSol }, run: async () => ({ ruling: "approve", reasoning: "MARKER_OK", solomon: "gemini", record: { diffHash: "x" }, stagedHash: "x" }), testDispute: vi.fn() });
    const events = readCardEvents(dir, CARD);
    const expectedCmd = `kj commit --card ${CARD} --cycle --base develop`;
    expect(rRev.cycle).toEqual({ next: expectedCmd });
    expect(lRev.mock.calls[0][0].command).toBe(expectedCmd);
    expect(rSol.cycle).toEqual({ next: expectedCmd });
    expect(lSol.mock.calls[0][0].command).toBe(expectedCmd);
    expect(events.some((e) => e.stop === "done")).toBe(false);
    expect(events.at(-1).next).toBe(expectedCmd);
  });

  it("launches kj code --card <id> --brief --cycle when recorded tests fail and no PR is open, recording commiter agent/model and sha", async () => {
    writeContract(FAIL_TEST);
    await stageApproved("// MARKER_PARTIAL\n");
    const launch = mkLaunch();
    const res = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "develop" }, deps: { runRole: roleFn("codex", "MARKER_BACKUP_MODEL"), launch } });
    const events = readCardEvents(dir, CARD);
    const expectedNext = `kj code --card ${CARD} --brief --cycle --base develop`;
    expect(git("rev-parse", "--short", "HEAD").trim()).toBe(res.sha);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls[0][0].command).toBe(expectedNext);
    expect(events.at(-1)).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, agent: "codex", model: "MARKER_BACKUP_MODEL", outcome: `committed ${res.sha}`, next: expectedNext });
    expect(events.at(-1).stop).toBeUndefined();
  });

  it("stops for a human naming the failing tests when recorded tests fail and a PR is already open", async () => {
    setGh("open");
    writeContract(FAIL_TEST);
    await stageApproved("// MARKER_PR_FAIL\n");
    const launch = mkLaunch();
    const res = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch } });
    const last = readCardEvents(dir, CARD).at(-1);
    expect(launch).not.toHaveBeenCalled();
    expect(last).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, outcome: `committed ${res.sha}`, stop: "human", next: null });
    expect(last.reason).toContain(TEST);
    expect(process.exitCode).toBe(1);
  });

  it("launches kj pr --cycle when recorded tests pass, whether no PR is open or one is already open", async () => {
    writeContract(PASS_TEST);
    await stageApproved("// MARKER_PASS_NO_PR\n");
    const lNoPr = mkLaunch();
    const rNoPr = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "develop" }, deps: { runRole: roleFn(), launch: lNoPr } });
    const evNoPr = readCardEvents(dir, CARD).at(-1);

    setGh("open");
    await stageApproved("// MARKER_PASS_OPEN_PR\n");
    const remoteBefore = git("rev-parse", "origin/main").trim();
    const lOpen = mkLaunch();
    const rOpen = await commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lOpen } });
    const evOpen = readCardEvents(dir, CARD).at(-1);

    expect(lNoPr).toHaveBeenCalledTimes(1);
    expect(lNoPr.mock.calls[0][0].command).toBe(`kj pr --card ${CARD} --cycle --base develop`);
    expect(evNoPr).toMatchObject({ next: `kj pr --card ${CARD} --cycle --base develop`, outcome: `committed ${rNoPr.sha}` });
    expect(evNoPr.stop).toBeUndefined();
    expect(lOpen).toHaveBeenCalledTimes(1);
    expect(lOpen.mock.calls[0][0].command).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(evOpen).toMatchObject({ next: `kj pr --card ${CARD} --cycle --base main`, outcome: `committed ${rOpen.sha}` });
    expect(evOpen.stop).toBeUndefined();
    expect(git("rev-parse", "origin/main").trim()).toBe(remoteBefore);
  });

  it("launches kj pr --cycle when the card has no recorded tests, and stops for a human when kj cannot run them", async () => {
    const none = await runStep("// MARKER_NO_CONTRACT\n");
    expect(none.launch).toHaveBeenCalledTimes(1);
    expect(none.ev).toMatchObject({ next: `kj pr --card ${CARD} --cycle --base main`, outcome: `committed ${none.res.sha}` });
    expect(none.ev.stop).toBeUndefined();

    put("package.json", JSON.stringify({ name: "MARKER_NO_RUNNER" }));
    git("add", "--", "package.json");
    writeContract(PASS_TEST);
    const cant = await runStep("// MARKER_UNRUNNABLE\n");
    expect(cant.launch).not.toHaveBeenCalled();
    expect(cant.ev).toMatchObject({ stop: "human", next: null, outcome: `committed ${cant.res.sha}` });
    expect(cant.ev.reason).toContain(cant.res.sha);
    expect(cant.ev.reason).toContain(TEST);
    expect(cant.ev.reason).toMatch(/commit\b.*\bmade/i);
    expect(cant.ev.reason).toMatch(/could not run/i);
    expect(process.exitCode).toBe(1);

    const err = await runStep("// MARKER_TEST_ERR\n", { runTests: async () => ({ error: "MARKER_RUN_ERR" }) });
    expect(err.launch).not.toHaveBeenCalled();
    expect(err.ev).toMatchObject({ stop: "human", next: null, outcome: `committed ${err.res.sha}` });
    expect(err.ev.reason).toContain(err.res.sha);
    expect(err.ev.reason).toContain(TEST);
    expect(err.ev.reason).toContain("MARKER_RUN_ERR");
    expect(err.ev.reason).toMatch(/commit\b.*\bmade/i);
    expect(err.ev.reason).toMatch(/could not run/i);
    expect(process.exitCode).toBe(1);
  });

  it("stops for a human when PR state fails with a remote, and launches kj pr --cycle without a remote when tests pass", async () => {
    writeContract(PASS_TEST);
    setGh("err");
    const ghErr = await runStep("// MARKER_GH_FAIL\n");
    expect(ghErr.launch).not.toHaveBeenCalled();
    expect(ghErr.ev).toMatchObject({ stop: "human", next: null, outcome: `committed ${ghErr.res.sha}` });
    expect(ghErr.ev.reason).toContain(ghErr.res.sha);
    expect(ghErr.ev.reason).toContain("MARKER_GH_ERR");
    expect(JSON.stringify(ghErr.ev)).not.toContain("kj pr");
    expect(process.exitCode).toBe(1);

    git("remote", "remove", "origin");
    const local = await runStep("// MARKER_NO_REMOTE\n");
    expect(local.launch).toHaveBeenCalledTimes(1);
    expect(local.ev).toMatchObject({ next: `kj pr --card ${CARD} --cycle --base main`, outcome: `committed ${local.res.sha}` });
    expect(local.ev.stop).toBeUndefined();
  });

  it("stops as anomaly on cycle commit failure, and without --cycle commits and launches nothing", async () => {
    put("src/a.js", "// MARKER_UNAPPROVED\n");
    git("add", "--", "src/a.js");
    const lFail = mkLaunch();
    await expect(commitCommand({ config: cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: lFail } })).rejects.toThrow();
    const evFail = readCardEvents(dir, CARD).at(-1);
    const countBefore = readCardEvents(dir, CARD).length;

    await stageApproved("// MARKER_NO_CYCLE\n");
    const lPlain = mkLaunch();
    const rPlain = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn(), launch: lPlain } });
    expect(lFail).not.toHaveBeenCalled();
    expect(evFail).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, outcome: "failed", next: null, stop: "anomaly" });
    expect(evFail.reason.length).toBeGreaterThan(0);
    expect(lPlain).not.toHaveBeenCalled();
    expect(git("rev-parse", "--short", "HEAD").trim()).toBe(rPlain.sha);
    expect(readCardEvents(dir, CARD)).toHaveLength(countBefore);
  });

  it("uses the full hash read once after git commit as oldvalue in update-ref so concurrent HEAD moves are not overwritten", async () => {
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const committedFlag = path.join(binDir, "committed");
    const movedFlag = path.join(binDir, "moved");
    const gitShim = path.join(binDir, "git");
    fs.writeFileSync(gitShim, `#!/bin/sh\nif [ "$1" = "diff" ] && [ -f "${committedFlag}" ] && [ ! -f "${movedFlag}" ] && [ "\${2#--}" = "$2" ]; then\n  "${realGit}" "$@"\n  rc=$?\n  : > "${movedFlag}"\n  "${realGit}" -c user.name=other -c user.email=other@example.com commit --allow-empty -qm "MARKER_CONCURRENT" >/dev/null 2>&1\n  exit $rc\nfi\n"${realGit}" "$@"\nrc=$?\nif [ "$1" = "commit" ] && [ $rc -eq 0 ]; then : > "${committedFlag}"; fi\nexit $rc\n`);
    fs.chmodSync(gitShim, 0o755);

    const hook = path.join(dir, ".git", "hooks", "pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\necho '// MARKER_HOOK_EDIT' >> src/a.js\nexec git add src/a.js\n");
    fs.chmodSync(hook, 0o755);
    await stageApproved("// MARKER_BEFORE_RACE\n");
    const err = await commitCommand({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { runRole: roleFn() } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/HEAD moved meanwhile/i);
    expect(git("log", "-1", "--format=%s").trim()).toBe("MARKER_CONCURRENT");
  });

  it("runRecordedTests returns green when recorded tests pass and verified when one fails", async () => {
    put("tests/pass.test.js", PASS_TEST);
    put(TEST, FAIL_TEST);
    const pass = await runRecordedTests({ projectDir: dir, paths: ["tests/pass.test.js"], logger: console });
    const fail = await runRecordedTests({ projectDir: dir, paths: ["tests/pass.test.js", TEST], logger: console });
    expect(pass).toEqual({ status: "green" });
    expect(fail).toEqual({ status: "verified" });
  });

  it("cycleCommit records the commiter hop and routes by runTests status", async () => {
    writeContract(PASS_TEST, false);
    const launch = mkLaunch();
    const red = await cycleCommit({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { launch, runTests: async () => ({ status: "verified" }) }, run: async () => ({ sha: "MARKER_SHA1", writtenBy: { agent: "codex", model: "MARKER_MODEL" } }) });
    const green = await cycleCommit({ config: cfg(), flags: { card: CARD, base: "main" }, deps: { launch, runTests: async () => ({ status: "green" }) }, run: async () => ({ sha: "MARKER_SHA2", writtenBy: { agent: "claude", model: "MARKER_MODEL2" } }) });
    expect(red.cycle).toEqual({ next: `kj code --card ${CARD} --brief --cycle --base main` });
    expect(green.cycle).toEqual({ next: `kj pr --card ${CARD} --cycle --base main` });
    expect(launch).toHaveBeenCalledTimes(2);
    expect(readCardEvents(dir, CARD).at(-1)).toMatchObject({ command: `kj commit --card ${CARD} --cycle`, agent: "claude", model: "MARKER_MODEL2", outcome: "committed MARKER_SHA2", next: `kj pr --card ${CARD} --cycle --base main` });
    expect(readCardEvents(dir, CARD).at(-1).stop).toBeUndefined();
  });

  it("allows three commits in one chain when the first two leave recorded tests failing and the third passes", async () => {
    writeContract('import test from "node:test";\nimport assert from "node:assert/strict";\nimport { a } from "../src/a.js";\ntest("MARKER_THREE_DELIVERIES", () => { assert.equal(a, 3); });\n');
    const expectedCode = `kj code --card ${CARD} --brief --cycle --base main`;
    const d1 = await runStep("export const a = 1;\n");
    const d2 = await runStep("export const a = 2;\n");
    const d3 = await runStep("export const a = 3;\n");
    const events = readCardEvents(dir, CARD);
    expect(d1.ev).toMatchObject({ outcome: `committed ${d1.res.sha}`, next: expectedCode });
    expect(d1.ev.stop).toBeUndefined();
    expect(d1.launch).toHaveBeenCalledTimes(1);
    expect(d1.launch.mock.calls[0][0].command).toBe(expectedCode);
    expect(d2.ev).toMatchObject({ outcome: `committed ${d2.res.sha}`, next: expectedCode });
    expect(d2.ev.stop).toBeUndefined();
    expect(d2.launch).toHaveBeenCalledTimes(1);
    expect(d2.launch.mock.calls[0][0].command).toBe(expectedCode);
    expect(d3.ev).toMatchObject({ outcome: `committed ${d3.res.sha}`, next: `kj pr --card ${CARD} --cycle --base main` });
    expect(d3.ev.stop).toBeUndefined();
    expect(d3.launch).toHaveBeenCalledTimes(1);
    expect(d3.launch.mock.calls[0][0].command).toBe(`kj pr --card ${CARD} --cycle --base main`);
    expect(events.filter((e) => e.start)).toHaveLength(1);
    expect(events.filter((e) => e.stop)).toHaveLength(0);
  });
});
