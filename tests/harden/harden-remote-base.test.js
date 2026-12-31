// HU-6208: kj harden and sealGoverns read the judge's kj version and base workflows from origin/<base>,
// falling back to local <base> only when origin/<base> does not exist, and report kept older hooks with the judge's version.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand } from "../../src/commands/harden.js";
import { checkHarden } from "../../src/harden/check.js";
import { baseRefOf, sealGoverns } from "../../src/harden/critical-seal.js";
import { installHooks } from "../../src/harden/harden-engine.js";
import { TEMPLATE_SINCE } from "../../src/harden/hook-templates.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const HOOKS = ["pre-commit", "commit-msg", "pre-push", "post-merge"];
const BASE_IGNORE = ".karajan/*\n!.karajan/hooks/\n.claude/settings.local.json\n";
const wfPin = (v, note = "MARKER_WF") => `# ${note}\n- run: npm install --no-save karajan-code@${v}\n`;

let root;
let prevKarajanHome;
let prevHome;

const runGit = (cwd) => (args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: isolatedGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
const gitIn = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
    cwd,
    encoding: "utf8",
    env: isolatedGitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });

const writeFiles = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
};

const commitAll = (dir, msg) => {
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-qm", msg, "--no-verify");
};

function setupRemoteRepo({ branch = "main", localFiles, remoteFiles = null }) {
  const origin = join(root, "origin.git");
  const other = join(root, "other");
  const clone = join(root, "clone");
  gitIn(root, "init", "-q", "--bare", "-b", branch, origin);
  gitIn(root, "clone", "-q", origin, other);
  gitIn(other, "checkout", "-qB", branch);
  writeFiles(other, { ".gitignore": BASE_IGNORE, ...localFiles });
  commitAll(other, "chore: local base");
  gitIn(other, "push", "-q", "-u", "origin", branch);
  gitIn(root, "clone", "-q", "-b", branch, origin, clone);
  if (remoteFiles) {
    writeFiles(other, remoteFiles);
    commitAll(other, "chore: remote base ahead");
    gitIn(other, "push", "-q", "origin", branch);
    gitIn(clone, "fetch", "-q");
  }
  return { clone, other, origin };
}

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const hookOf = (res, name) => res.hooks.find((h) => h.hook === name);
const joined = (fn) => fn.mock.calls.flat().join("\n");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-hu6208-")));
  prevKarajanHome = process.env.KARAJAN_HOME;
  prevHome = process.env.HOME;
  process.env.KARAJAN_HOME = join(root, "kj-home");
  process.env.HOME = join(root, "home");
  mkdirSync(process.env.KARAJAN_HOME, { recursive: true });
  mkdirSync(process.env.HOME, { recursive: true });
});

afterEach(() => {
  if (prevKarajanHome === undefined) delete process.env.KARAJAN_HOME;
  else process.env.KARAJAN_HOME = prevKarajanHome;
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

describe("HU-6208: kj harden and sealGoverns read judge version from origin/<base>", () => {
  it("reads the latest template release from origin/main over stale local main 5.11.0 in --dry-run and marks all four hooks updated", async () => {
    const latestTemplate = Object.values(TEMPLATE_SINCE).sort((a, b) => {
      const left = a.split(".").map(Number);
      const right = b.split(".").map(Number);
      return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
    }).at(-1);
    const { clone } = setupRemoteRepo({
      localFiles: { "bin/kj.js": 'import "../src/cli.js";\n', "package.json": JSON.stringify({ name: "karajan-code", version: "5.11.0" }) },
      remoteFiles: { "package.json": JSON.stringify({ name: "karajan-code", version: latestTemplate }) },
    });
    gitIn(clone, "checkout", "-qb", "feat/hu-6208-ac1", "origin/main");
    await installHooks({ projectDir: clone, baseBranch: "main", judgeVersion: [5, 11, 0] });

    const logger = makeLogger();
    const res = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, dryRun: true, logger });

    expect(res.ok).toBe(true);
    for (const h of HOOKS) {
      expect(hookOf(res, h)).toMatchObject({ hook: h, action: "updated" });
      expect(hookOf(res, h).judgeVersion).toBeUndefined();
      expect(joined(logger.info)).toContain(`${h}: updated`);
      expect(joined(logger.info)).not.toMatch(new RegExp(`^\\s*• ${h}:\\s*unchanged$`, "m"));
    }
    expect(res.generation).not.toHaveProperty("previousTemplate");
  });

  it("reads the judge version from the local base branch when no origin/<base> exists", async () => {
    const local = join(root, "local-only");
    mkdirSync(local, { recursive: true });
    gitIn(local, "init", "-q", "-b", "main");
    writeFiles(local, {
      ".gitignore": BASE_IGNORE,
      "bin/kj.js": 'import "../src/cli.js";\n',
      "package.json": JSON.stringify({ name: "karajan-code", version: "5.40.0" }),
    });
    commitAll(local, "chore: local 5.40.0");
    gitIn(local, "checkout", "-qb", "feat/hu-6208-ac2");

    const logger = makeLogger();
    const res = await hardenCommand({ projectDir: local, config: false, ci: false, guidelines: false, logger });

    expect(res.ok).toBe(true);
    for (const h of HOOKS) expect(hookOf(res, h)).toMatchObject({ hook: h, action: "deferred", judgeVersion: "5.40.0" });
    expect(res.generation.previousTemplate).toEqual({ "pre-commit": "5.54.0", "pre-push": "5.41.0", "commit-msg": "5.61.0", "post-merge": "5.61.0" });
    expect(joined(logger.warn)).toContain("kj 5.40.0");
  });

  it("reads 5.40.0 from origin/main's kj-verdicts.yml when origin/main has no bin/kj.js and local main pins an older kj", async () => {
    const { clone } = setupRemoteRepo({
      localFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.11.0") },
      remoteFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.40.0") },
    });
    gitIn(clone, "checkout", "-qb", "feat/hu-6208-ac3", "origin/main");

    const logger = makeLogger();
    const res = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, logger });

    expect(res.ok).toBe(true);
    for (const h of HOOKS) expect(hookOf(res, h)).toMatchObject({ hook: h, action: "deferred", judgeVersion: "5.40.0" });
    expect(joined(logger.warn)).toContain("kj 5.40.0");
    expect(joined(logger.warn)).not.toContain("kj 5.11.0");
  });

  it("reports a kept older hook with the judge's version (text, --dry-run, --json) even when disk bytes do not change, keeping kj check and previousTemplate", async () => {
    const { clone } = setupRemoteRepo({
      localFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.11.0") },
      remoteFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.40.0") },
    });
    gitIn(clone, "checkout", "-qb", "feat/hu-6208-ac4", "origin/main");
    await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, logger: makeLogger() });
    const preCommitPath = join(clone, ".karajan", "hooks", "pre-commit");
    const before = readFileSync(preCommitPath, "utf8");

    const textLogger = makeLogger();
    const res = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, logger: textLogger });
    const dryLogger = makeLogger();
    const dry = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, dryRun: true, logger: dryLogger });
    const jsonLogger = makeLogger();
    await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, json: true, logger: jsonLogger });
    const jsonOut = JSON.parse(jsonLogger.info.mock.calls.at(-1)[0]);
    const checked = await checkHarden({ projectDir: clone, profile: "standard" });

    expect(readFileSync(preCommitPath, "utf8")).toBe(before);
    expect(res.generation.previousTemplate).toEqual({ "pre-commit": "5.54.0", "pre-push": "5.41.0", "commit-msg": "5.61.0", "post-merge": "5.61.0" });
    expect(checked.checks.filter((c) => c.id.startsWith("hook:") && !c.ok)).toEqual([]);
    for (const out of [res, dry, jsonOut]) {
      expect(hookOf(out, "prepare-commit-msg").action).toBe("unchanged");
      for (const h of HOOKS) {
        expect(hookOf(out, h).action).not.toBe("unchanged");
        expect(hookOf(out, h).action).toMatch(/deferred|kept|older/i);
        expect(hookOf(out, h).judgeVersion).toBe("5.40.0");
      }
    }
    for (const l of [textLogger, dryLogger]) {
      const output = `${joined(l.info)}\n${joined(l.warn)}`;
      expect(joined(l.info)).not.toMatch(/pre-commit:\s*unchanged/);
      expect(output).toContain("5.40.0");
      expect(output).toContain("merge this seal PR");
      expect(output).toContain("kj harden again");
    }
  });

  it("sealGoverns reads base pin and workflow base copy from origin/main instead of stale local main", () => {
    const { clone } = setupRemoteRepo({
      localFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.26.1", "MARKER_LOCAL_OLD") },
      remoteFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.40.0", "MARKER_REMOTE_BASE") },
    });
    const wfFile = ".github/workflows/kj-verdicts.yml";
    const hook = { file: ".karajan/hooks/pre-commit", sha256: "a1" };
    const wfEntry = { file: wfFile, sha256: "w1" };
    const isGovernance = (f) => f === wfFile || f === ".karajan/policy.yml";
    const git = runGit(clone);

    expect(sealGoverns({ hashed: [hook], previous: { files: [{ ...hook, sha256: "a0" }] }, isGovernance, run: git, baseBranch: "main" })).toBeNull();
    expect(sealGoverns({
      hashed: [wfEntry],
      previous: { files: [{ ...wfEntry, sha256: "w0" }] },
      isGovernance,
      run: git,
      baseBranch: "main",
      readNow: (f) => (f === wfFile ? wfPin("5.62.0", "MARKER_REMOTE_BASE") : null),
    })).toBeNull();
    expect(sealGoverns({
      hashed: [wfEntry],
      previous: { files: [{ ...wfEntry, sha256: "w0" }] },
      isGovernance,
      run: git,
      baseBranch: "main",
      readNow: () => `${wfPin("5.62.0", "MARKER_REMOTE_BASE")}- run: echo MARKER_EXTRA\n`,
    })).toMatch(/governance config/);
  });

  it("reads origin/develop when base_branch is develop, and falls back to local develop only when origin/develop does not exist", async () => {
    const { clone } = setupRemoteRepo({
      branch: "develop",
      localFiles: { ".karajan/kj.config.yml": "base_branch: develop\n", ".github/workflows/kj-verdicts.yml": wfPin("5.11.0") },
      remoteFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.40.0") },
    });
    gitIn(clone, "checkout", "-qb", "feat/hu-6208-ac6", "origin/develop");
    const hook = { file: ".karajan/hooks/pre-commit", sha256: "a1" };
    const prev = { files: [{ ...hook, sha256: "a0" }] };
    const isGovernance = (f) => f === ".karajan/policy.yml";

    const remoteRes = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, dryRun: true, logger: makeLogger() });
    const remoteGoverns = sealGoverns({ hashed: [hook], previous: prev, isGovernance, run: runGit(clone), baseBranch: "develop" });

    expect(hookOf(remoteRes, "pre-commit")).toMatchObject({ action: "deferred", judgeVersion: "5.40.0" });
    expect(remoteGoverns).toBeNull();

    gitIn(clone, "branch", "-dr", "origin/develop");
    gitIn(clone, "remote", "remove", "origin");

    const localRes = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, dryRun: true, logger: makeLogger() });
    const localGoverns = sealGoverns({ hashed: [hook], previous: prev, isGovernance, run: runGit(clone), baseBranch: "develop" });

    expect(hookOf(localRes, "pre-commit")).toMatchObject({ action: "deferred", judgeVersion: "5.11.0" });
    expect(localGoverns).toMatch(/kj 5\.11\.0, which reads no unsigned seal/);
  });

  it("baseRefOf returns origin/<base> when present (including slashed names), else local <base> even with no remote", () => {
    const { clone } = setupRemoteRepo({ branch: "release/1.0", localFiles: { "README.md": "hi\n" } });
    const git = runGit(clone);
    expect(baseRefOf(git, "release/1.0")).toBe("origin/release/1.0");
    gitIn(clone, "branch", "-dr", "origin/release/1.0");
    expect(baseRefOf(git, "release/1.0")).toBe("release/1.0");

    const local = join(root, "no-remote");
    mkdirSync(local, { recursive: true });
    gitIn(local, "init", "-q", "-b", "main");
    writeFiles(local, { "README.md": "hi\n" });
    commitAll(local, "chore: init");
    expect(baseRefOf(runGit(local))).toBe("main");
    expect(baseRefOf(runGit(local), "release/1.0")).toBe("release/1.0");
  });

  it("keeps a hand-edited hook waiting for the judge as kept-edited with its own advice and bytes intact", async () => {
    const { clone } = setupRemoteRepo({
      localFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.11.0") },
      remoteFiles: { ".github/workflows/kj-verdicts.yml": wfPin("5.40.0") },
    });
    gitIn(clone, "checkout", "-qb", "feat/hu-6208-edited", "origin/main");
    const { generation } = await installHooks({ projectDir: clone, judgeVersion: [5, 40, 0] });
    writeFiles(clone, { [PROVENANCE_FILE]: JSON.stringify({ kj_version: "5.40.0", generation, files: [] }) });
    const preCommitPath = join(clone, ".karajan", "hooks", "pre-commit");
    const edited = readFileSync(preCommitPath, "utf8").replace(/(>>> kj:managed:hook:pre-commit .*\n)/, "$1# MARKER_BY_HAND\n");
    writeFileSync(preCommitPath, edited);

    const logger = makeLogger();
    const res = await hardenCommand({ projectDir: clone, config: false, ci: false, guidelines: false, logger });

    expect(hookOf(res, "pre-commit")).toMatchObject({ hook: "pre-commit", action: "kept-edited" });
    expect(hookOf(res, "pre-commit").judgeVersion).toBeUndefined();
    expect(hookOf(res, "commit-msg")).toMatchObject({ hook: "commit-msg", action: "deferred", judgeVersion: "5.40.0" });
    expect(readFileSync(preCommitPath, "utf8")).toBe(edited);
    expect(joined(logger.info)).toContain("• pre-commit: kept-edited");
    expect(joined(logger.warn)).toContain("pre-commit has a managed block edited by hand, so kj harden left it as it is");
    expect(joined(logger.warn)).not.toContain("the pre-commit changes in two steps");
  });
});
