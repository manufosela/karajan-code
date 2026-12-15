// HU-5749 (ADR 0083): kj review --staged judges each commit against the commit line budget.
// Defaults are 200 code / 400 test lines weighted by language (warn by default, block with
// method_gates.commit_size: block); legacy pr_size_max without commit_size_max acts as the
// commit budget with a one-time migration notice; a policy net_lines_added max stays the source.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { loadConfig } from "../../src/config.js";
import { withKarajanHome } from "../../src/utils/paths.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const linesOf = (n, prefix = "MARKER_LINE") => `${Array.from({ length: n }, (_, i) => `${prefix}_${i}`).join("\n")}\n`;
const writeFile = (filePath, text) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
};
const migrationLines = (lines) => lines.filter((l) => /pr_size_max/.test(l) && /commit_size_max/.test(l));

describe("kj review --staged commit line budget (HU-5749)", () => {
  let dir;
  let home;
  const cwd0 = process.cwd();
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv() });

  const stageFiles = (files) => {
    for (const rel of ["src/app.js", "src/App.swift", "tests/app.test.js", "tests/AppTests.swift"]) fs.rmSync(path.join(dir, rel), { force: true });
    for (const [rel, count] of Object.entries(files)) writeFile(path.join(dir, rel), linesOf(count));
    git("add", "-A", "--", "src", "tests");
    seedRagLedger(dir, Object.keys(files));
  };

  const capture = async (fn) => {
    const lines = [];
    const push = (...a) => lines.push(a.join(" "));
    const spies = [
      vi.spyOn(console, "log").mockImplementation(push),
      vi.spyOn(console, "warn").mockImplementation(push),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (lines.push(...String(chunk).split("\n").filter(Boolean)), true)),
    ];
    try {
      const r = await fn({ info: push, warn: push, error: push });
      return { r, lines, out: lines.join("\n"), exitCode: process.exitCode };
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  };

  const runGate = (flags, methodGates = {}) => {
    process.exitCode = 0;
    reviewMock.mockClear();
    return capture((logger) => reviewGateCommand({ config: { projectDir: dir, method_gates: methodGates }, logger, flags }));
  };
  const runStaged = (methodGates = {}) => runGate({ staged: true }, methodGates);
  const commitFiles = (files, msg) => {
    for (const [rel, val] of Object.entries(files)) writeFile(path.join(dir, rel), typeof val === "string" ? val : linesOf(val));
    git("add", "--", ...Object.keys(files));
    git("commit", "-qm", msg);
    return git("rev-parse", "--short=7", "HEAD").toString().trim();
  };
  const runRange = (range, methodGates = {}) => {
    seedRagLedger(dir, git("diff", "--name-only", range).toString().split("\n").filter(Boolean));
    return runGate({ range }, methodGates);
  };

  const runStagedWithYaml = (projectCfg) => {
    process.exitCode = 0;
    reviewMock.mockClear();
    writeFile(path.join(home, "kj.config.yml"), "{}\n");
    writeFile(path.join(dir, ".karajan", "kj.config.yml"), JSON.stringify(projectCfg));
    return withKarajanHome(home, () => capture(async (logger) => {
      const { config } = await loadConfig(dir);
      return reviewGateCommand({ config: { ...config, projectDir: dir }, logger, flags: { staged: true } });
    }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-commit-size-")));
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-commit-size-home-")));
    git("init", "-q");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    git("config", "merge.conflictStyle", "merge");
    commitFiles({ "seed.txt": "base\n" }, "base");
    process.chdir(dir);
    reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
  });

  afterEach(() => {
    process.chdir(cwd0);
    process.exitCode = 0;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("defaults to 200 code and 400 test lines, warns by default and says partition the commit when over", async () => {
    stageFiles({ "src/app.js": 200, "tests/app.test.js": 400 });
    const atLimit = await runStagedWithYaml({});
    expect(atLimit.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(atLimit.out).not.toMatch(/partition the commit/i);
    expect(migrationLines(atLimit.lines)).toHaveLength(0);

    stageFiles({ "src/app.js": 201, "tests/app.test.js": 2 });
    const overCode = await runStaged({});
    expect(overCode).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(overCode.out).toMatch(/\b201\b[\s\S]*\b200\b[\s\S]*partition the commit/i);

    stageFiles({ "src/app.js": 10, "tests/app.test.js": 401 });
    const overTests = await runStaged({});
    expect(overTests).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(overTests.out).toMatch(/\b401\b[\s\S]*\b400\b[\s\S]*partition the commit/i);
  });

  it("weights default 200/400 commit limits by language and blocks with method_gates.commit_size: block", async () => {
    stageFiles({ "src/App.swift": 400, "tests/AppTests.swift": 800 });
    const swiftAtLimit = await runStaged({ commit_size: "block" });
    expect(swiftAtLimit.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    stageFiles({ "src/App.swift": 402, "tests/AppTests.swift": 2 });
    const swiftWarn = await runStaged({});
    expect(swiftWarn.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(swiftWarn.out).toMatch(/\b402\b[\s\S]*\b201\b[\s\S]*partition the commit/i);

    stageFiles({ "src/app.js": 100, "src/App.swift": 202, "tests/app.test.js": 2 });
    const mixedBlocked = await runStaged({ commit_size: "block" });
    expect(mixedBlocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(mixedBlocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(mixedBlocked.out).toMatch(/\b302\b[\s\S]*\b201\b[\s\S]*partition the commit/i);

    stageFiles({ "src/app.js": 10, "tests/AppTests.swift": 802 });
    const swiftTestsBlocked = await runStaged({ commit_size: "block" });
    expect(swiftTestsBlocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(swiftTestsBlocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(swiftTestsBlocked.out).toMatch(/\b802\b[\s\S]*\b401\b[\s\S]*\b400\b[\s\S]*partition the commit/i);
  });

  it("uses method_gates.commit_size_max and commit_test_size_max weighted by language when configured", async () => {
    const gates = { commit_size: "block", commit_size_max: 100, commit_test_size_max: 50 };

    stageFiles({ "src/App.swift": 200, "tests/AppTests.swift": 100 });
    const within = await runStaged(gates);
    expect(within.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    stageFiles({ "src/App.swift": 202, "tests/AppTests.swift": 2 });
    const overCode = await runStaged(gates);
    expect(overCode.r.verdict).toBe("rejected");
    expect(reviewMock).not.toHaveBeenCalled();
    expect(overCode.out).toMatch(/\b202\b[\s\S]*\b101\b[\s\S]*\b100\b[\s\S]*partition the commit/i);

    stageFiles({ "src/app.js": 10, "tests/app.test.js": 51 });
    const overTests = await runStaged(gates);
    expect(overTests.r.verdict).toBe("rejected");
    expect(reviewMock).not.toHaveBeenCalled();
    expect(overTests.out).toMatch(/\b51\b[\s\S]*\b50\b[\s\S]*partition the commit/i);
  });

  // Runs BEFORE the legacy-only test so no once-per-process guard has fired yet.
  it("prefers commit_size_max over legacy pr_size_max and emits no migration notice", async () => {
    const cfg = { method_gates: { pr_size_max: 50, commit_size_max: 80, commit_size: "block" } };

    stageFiles({ "src/app.js": 60, "tests/app.test.js": 2 });
    const within = await runStagedWithYaml(cfg);
    expect(within.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(within.out).not.toMatch(/over the 50-line limit|partition the commit/i);
    expect(migrationLines(within.lines)).toHaveLength(0);

    stageFiles({ "src/app.js": 85, "tests/app.test.js": 2 });
    const over = await runStagedWithYaml(cfg);
    expect(over.r.verdict).toBe("rejected");
    expect(reviewMock).not.toHaveBeenCalled();
    expect(over.out).toMatch(/\b80\b[\s\S]*partition the commit/i);
    expect(migrationLines(over.lines)).toHaveLength(0);
  });

  it("uses legacy pr_size_max as the commit budget when commit_size_max is absent and says once to migrate", async () => {
    const legacyCfg = { method_gates: { pr_size_max: 50, commit_size: "block" } };

    stageFiles({ "src/app.js": 60, "tests/app.test.js": 2 });
    const first = await runStagedWithYaml(legacyCfg);
    expect(first).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(first.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(first.out).toMatch(/\b50\b[\s\S]*partition the commit/i);
    const noticesFirst = migrationLines(first.lines);
    expect(noticesFirst).toHaveLength(1);
    expect(noticesFirst[0]).toMatch(/migrat|renam|replace|move/i);

    const second = await runStagedWithYaml(legacyCfg);
    expect(second.r.verdict).toBe("rejected");
    expect(reviewMock).not.toHaveBeenCalled();
    expect(second.out).toMatch(/\b50\b/);
    expect(migrationLines(second.lines)).toHaveLength(0);

    stageFiles({ "src/app.js": 40, "tests/app.test.js": 2 });
    const within = await runStagedWithYaml(legacyCfg);
    expect(within.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(migrationLines(within.lines)).toHaveLength(0);
  });

  it("keeps a policy net_lines_added max as the commit budget source over commit_size_max", async () => {
    const writePolicy = (max) => writeFile(
      path.join(dir, ".karajan", "policy.yml"),
      `version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: ${max} }\n`,
    );

    writePolicy(40);
    stageFiles({ "src/App.swift": 70, "tests/AppTests.swift": 2 });
    const withinPolicy = await runStaged({ commit_size: "block", commit_size_max: 200 });
    expect(withinPolicy.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    stageFiles({ "src/App.swift": 82, "tests/AppTests.swift": 2 });
    const overPolicyBlock = await runStaged({ commit_size: "block", commit_size_max: 200 });
    expect(overPolicyBlock).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(overPolicyBlock.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(overPolicyBlock.out).toMatch(/\b82\b[\s\S]*\b41\b[\s\S]*\b40\b[\s\S]*(policy|loc-budget)[\s\S]*partition the commit/i);

    stageFiles({ "src/app.js": 50, "tests/app.test.js": 2 });
    const overPolicyWarn = await runStaged({ commit_size_max: 200 });
    expect(overPolicyWarn.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    const sizeWarnLine = overPolicyWarn.lines.find((l) => /partition the commit/i.test(l));
    expect(sizeWarnLine).toBeDefined();
    expect(sizeWarnLine).toMatch(/\b40\b/);
    expect(sizeWarnLine).toMatch(/policy|loc-budget/i);

    writePolicy(300);
    stageFiles({ "src/app.js": 250, "tests/app.test.js": 2 });
    const higherPolicyAllows = await runStaged({ commit_size: "block", commit_size_max: 100 });
    expect(higherPolicyAllows.r.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);

    stageFiles({ "src/app.js": 310, "tests/app.test.js": 2 });
    const higherPolicyBlocks = await runStaged({ commit_size: "block", commit_size_max: 100 });
    expect(higherPolicyBlocks.r.verdict).toBe("rejected");
    expect(reviewMock).not.toHaveBeenCalled();
    expect(higherPolicyBlocks.out).toMatch(/\b300\b/);
    expect(higherPolicyBlocks.out).toMatch(/partition the commit/i);
  });

  it("judges --range per commit: two commits of 120 JS lines pass a 200 budget with no warning", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();
    commitFiles({ "src/a.js": 120, "tests/app.test.js": 2 }, "first 120");
    commitFiles({ "src/b.js": 120 }, "second 120");

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).not.toMatch(/partition the commit|over the 200-line limit/i);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(blocked.out).not.toMatch(/partition the commit|over the 200-line limit/i);
  });

  it("catches an oversized earlier commit in --range even when a later commit shrinks it, naming its short sha", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();
    const firstSha = commitFiles({ "src/app.js": 260, "tests/app.test.js": 2 }, "oversized 260");
    const secondSha = commitFiles({ "src/app.js": 160 }, "shrink by 100");

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).toContain(firstSha);
    expect(warned.out).not.toContain(secondSha);
    expect(warned.out).toMatch(/\b260\b[\s\S]*\b200\b[\s\S]*partition the commit/i);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toContain(firstSha);
    expect(blocked.out).not.toContain(secondSha);
    expect(blocked.out).toMatch(/\b260\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
  });

  it("measures a clean --no-ff merge at 0 lines and applies language weighting and exemptions per commit in --range", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();
    const mainBranch = git("rev-parse", "--abbrev-ref", "HEAD").toString().trim();
    git("checkout", "-qb", "side");
    commitFiles({ "src/a.js": 120, "tests/app.test.js": 2 }, "side one");
    commitFiles({ "src/b.js": 120 }, "side two");
    git("checkout", "-q", mainBranch);
    commitFiles({ "src/App.swift": 400, "docs/guide.md": 300 }, "swift and docs");
    git("merge", "-q", "--no-ff", "side", "-m", "merge side");

    const ok = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(ok).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(ok.out).not.toMatch(/partition the commit/i);

    const overSha = commitFiles({ "src/Big.swift": 402 }, "swift over");
    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toContain(overSha);
    expect(blocked.out).toMatch(/\b402\b[\s\S]*\b201\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
  });

  it("measures a conflict-resolving merge by what it introduces beyond the auto-merge, naming its short sha", async () => {
    commitFiles({ "src/shared.js": "MARKER_BASE\n" }, "shared base");
    const base = git("rev-parse", "HEAD").toString().trim();
    const mainBranch = git("rev-parse", "--abbrev-ref", "HEAD").toString().trim();
    git("checkout", "-qb", "side");
    const side1Sha = commitFiles({ "src/shared.js": "MARKER_SIDE\n", "src/a.js": 120, "tests/app.test.js": 2 }, "side one");
    const side2Sha = commitFiles({ "src/b.js": 120 }, "side two");
    git("checkout", "-q", mainBranch);
    const mainSha = commitFiles({ "src/shared.js": "MARKER_MAIN\n" }, "main conflict");
    expect(() => git("merge", "-q", "--no-ff", "side")).toThrow();
    writeFile(path.join(dir, "src/shared.js"), linesOf(265, "MARKER_MERGE"));
    git("add", "src/shared.js");
    git("commit", "-qm", "merge side resolving conflict");
    const mergeSha = git("rev-parse", "--short=7", "HEAD").toString().trim();
    const others = new RegExp(`${side1Sha}|${side2Sha}|${mainSha}`);

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).toContain(mergeSha);
    expect(warned.out).not.toMatch(others);
    expect(warned.out).toMatch(/\b2[56]\d\b[\s\S]*\b200\b[\s\S]*partition the commit/i);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toContain(mergeSha);
    expect(blocked.out).not.toMatch(others);
    expect(blocked.out).toMatch(/\b2[56]\d\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
  });
});
