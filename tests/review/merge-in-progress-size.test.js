// HU-5981: kj review --staged counts only what a merge resolution adds beyond
// git's automatic merge of HEAD and MERGE_HEAD, never what comes from the base
// branch; policy net_lines_added judges the same lines and the governance seal is not relaxed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({
    available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [],
  })),
}));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()),
  checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }),
}));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const linesOf = (n, prefix = "MARKER_LINE") => `${Array.from({ length: n }, (_, i) => `const ${prefix}_${i} = ${i};`).join("\n")}\n`;

const writeFile = (filePath, text) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
};

const POLICY_MAX_200 = [
  "version: 1",
  "invariants:",
  "  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: 200, enforcement: deny }",
  "",
].join("\n");

describe("kj review --staged size budget during a merge in progress (HU-5981)", () => {
  let dir;
  const extraDirs = [];
  const cwd0 = process.cwd();

  const gitAt = (repo, ...args) =>
    execFileSync("git", ["-C", repo, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });

  const commitFiles = (repo, files, msg) => {
    for (const [rel, val] of Object.entries(files)) {
      writeFile(path.join(repo, rel), typeof val === "string" ? val : linesOf(val));
    }
    gitAt(repo, "add", "--", ...Object.keys(files));
    gitAt(repo, "commit", "-qm", msg);
  };

  const startConflictingMerge = (repo, targetBranch) => {
    try {
      gitAt(repo, "merge", "-q", "--no-ff", targetBranch);
      return { conflicted: false };
    } catch {
      return { conflicted: true };
    }
  };

  const prepareBaseConflict = (repo, { baseFiles = {}, branchName = "feat/hu-5981" } = {}) => {
    gitAt(repo, "checkout", "-qb", branchName);
    commitFiles(repo, { "src/shared.js": "const MARKER_BRANCH = 1;\n" }, "branch change");
    gitAt(repo, "checkout", "-q", "main");
    commitFiles(
      repo,
      { "src/shared.js": "const MARKER_MAIN = 2;\n", ...baseFiles },
      "main upstream work",
    );
    gitAt(repo, "checkout", "-q", branchName);
    return startConflictingMerge(repo, "main");
  };

  const runStaged = async (repo, methodGates = {}) => {
    process.exitCode = 0;
    reviewMock.mockClear();
    const stagedFiles = gitAt(repo, "diff", "--cached", "--name-only").split("\n").filter(Boolean);
    seedRagLedger(repo, stagedFiles);
    const lines = [];
    const push = (...a) => lines.push(a.join(" "));
    const spies = [
      vi.spyOn(console, "log").mockImplementation(push),
      vi.spyOn(console, "warn").mockImplementation(push),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (lines.push(...String(chunk).split("\n").filter(Boolean)), true)),
    ];
    try {
      const r = await reviewGateCommand({
        config: { projectDir: repo, method_gates: methodGates },
        logger: { info: push, warn: push, error: push },
        flags: { staged: true },
      });
      return { r, lines, out: lines.join("\n"), exitCode: process.exitCode };
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  };

  const readDecisions = (repo) =>
    fs.readFileSync(path.join(repo, ".karajan", "policy-decisions.jsonl"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-merge-staged-")));
    gitAt(dir, "init", "-q", "-b", "main");
    gitAt(dir, "config", "user.email", "t@t");
    gitAt(dir, "config", "user.name", "t");
    gitAt(dir, "config", "merge.conflictStyle", "merge");
    commitFiles(dir, {
      "src/shared.js": "const MARKER_BASE = 0;\n",
      "tests/app.test.js": "const MARKER_TEST_BASE = 0;\n",
    }, "initial base");
    process.chdir(dir);
    reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
  });

  afterEach(() => {
    process.chdir(cwd0);
    process.exitCode = 0;
    fs.rmSync(dir, { recursive: true, force: true });
    while (extraDirs.length > 0) fs.rmSync(extraDirs.pop(), { recursive: true, force: true });
  });

  it("counts what comes from the base branch as 0 when a conflicting merge is resolved", async () => {
    const merge = prepareBaseConflict(dir, {
      baseFiles: {
        "src/upstream.js": linesOf(300, "MARKER_UP"),
        "tests/upstream.test.js": linesOf(450, "MARKER_UP_TEST"),
      },
    });
    expect(merge.conflicted).toBe(true);

    writeFile(path.join(dir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_BRANCH = 1;\n");
    gitAt(dir, "add", "src/shared.js");

    const blocked = await runStaged(dir, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(blocked.out).not.toMatch(/over the 200-line limit|over the 400-line test limit|over the ~150 ideal|partition the commit/i);

    const warned = await runStaged(dir, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).not.toMatch(/over the 200-line limit|over the 400-line test limit|over the ~150 ideal|partition the commit/i);
  });

  it("counts only the lines added by the resolution beyond git's auto-merge of HEAD and MERGE_HEAD", async () => {
    const merge = prepareBaseConflict(dir, {
      baseFiles: { "src/upstream.js": linesOf(300, "MARKER_UP") },
    });
    expect(merge.conflicted).toBe(true);

    // 175 lines replacing 5 conflict-marker lines = 170 net lines, inside (150, 200].
    writeFile(path.join(dir, "src/shared.js"), linesOf(175, "MARKER_RESOLVE"));
    gitAt(dir, "add", "src/shared.js");

    const res = await runStaged(dir, { commit_size: "block", pr_size_warn: 150 });
    expect(res).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(res.out).toMatch(/\b1[67]\d net lines of code, over the ~150 ideal, within the 200 limit/);
    expect(res.out).not.toMatch(/\b4[67]\d\b|over the 200-line limit|partition the commit/i);
  });

  it("measures a merge in progress against the auto-merge baseline inside a linked git worktree", async () => {
    const wtDir = path.join(os.tmpdir(), `kj-merge-wt-${path.basename(dir)}`);
    extraDirs.push(wtDir);
    gitAt(dir, "worktree", "add", "-q", "-b", "feat/wt", wtDir);

    commitFiles(wtDir, { "src/shared.js": "const MARKER_WT = 1;\n" }, "worktree change");
    commitFiles(dir, {
      "src/shared.js": "const MARKER_MAIN = 2;\n",
      "src/upstream.js": linesOf(300, "MARKER_UP"),
    }, "main upstream work");

    const merge = startConflictingMerge(wtDir, "main");
    expect(merge.conflicted).toBe(true);
    expect(fs.statSync(path.join(wtDir, ".git")).isFile()).toBe(true);

    writeFile(path.join(wtDir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_WT = 1;\n");
    gitAt(wtDir, "add", "src/shared.js");

    process.chdir(wtDir);
    const res = await runStaged(wtDir, { commit_size: "block" });
    expect(res).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(res.out).not.toMatch(/over the 200-line limit|partition the commit/i);
  });

  it("refuses or warns when the merge resolution itself exceeds the code commit budget, without adding the base's lines", async () => {
    const merge = prepareBaseConflict(dir, {
      baseFiles: { "src/upstream.js": linesOf(300, "MARKER_UP") },
    });
    expect(merge.conflicted).toBe(true);

    // 265 lines replacing 5 conflict-marker lines = 260 net lines (vs ~564 if base counted).
    writeFile(path.join(dir, "src/shared.js"), linesOf(265, "MARKER_OVER"));
    gitAt(dir, "add", "src/shared.js");

    const blocked = await runStaged(dir, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toMatch(/\b2[56]\d\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
    expect(blocked.out).not.toMatch(/\b5[56]\d\b/);

    const warned = await runStaged(dir, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).toMatch(/\b2[56]\d\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
    expect(warned.out).not.toMatch(/\b5[56]\d\b/);
  });

  it("refuses or warns when the merge resolution itself exceeds the test commit budget", async () => {
    const merge = prepareBaseConflict(dir, {
      baseFiles: {
        "src/upstream.js": linesOf(300, "MARKER_UP"),
        "tests/upstream.test.js": linesOf(450, "MARKER_UP_TEST"),
      },
    });
    expect(merge.conflicted).toBe(true);

    writeFile(path.join(dir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_BRANCH = 1;\n");
    writeFile(path.join(dir, "tests/resolution.test.js"), linesOf(420, "MARKER_RES_TEST"));
    gitAt(dir, "add", "src/shared.js", "tests/resolution.test.js");

    const blocked = await runStaged(dir, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toMatch(/\b420 net lines of tests[\s\S]*400-line test limit[\s\S]*partition the commit/i);
    expect(blocked.out).not.toMatch(/of code[\s\S]*over the 200-line limit|\b8[67]\d\b/i);

    const warned = await runStaged(dir, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).toMatch(/\b420 net lines of tests[\s\S]*400-line test limit/i);
    expect(warned.out).not.toMatch(/of code[\s\S]*over the 200-line limit|\b8[67]\d\b/i);
  });

  it("measures the staged diff exactly as before when no merge is in progress", async () => {
    commitFiles(dir, { ".karajan/policy.yml": POLICY_MAX_200 }, "add policy");

    writeFile(path.join(dir, "src/app.js"), linesOf(180, "MARKER_APP"));
    writeFile(path.join(dir, "tests/app.test.js"), linesOf(2, "MARKER_APP_TEST"));
    gitAt(dir, "add", "src/app.js", "tests/app.test.js");

    const within = await runStaged(dir, { commit_size: "block", pr_size_warn: 150 });
    expect(within).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(within.out).toMatch(/180 net lines of code, over the ~150 ideal, within the 200 limit/);

    writeFile(path.join(dir, "src/app.js"), linesOf(210, "MARKER_APP"));
    gitAt(dir, "add", "src/app.js");

    const blocked = await runStaged(dir, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toMatch(/210 net lines of code[\s\S]*over the 200-line limit/);

    const policyDenied = await runStaged(dir, { commit_size: "warn" });
    expect(policyDenied).toMatchObject({ exitCode: 1, r: { verdict: "rejected", reviewer: "policy" } });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(policyDenied.r.issues[0].description).toMatch(/\[loc-budget\][\s\S]*net_lines_added=210\b/);
  });

  it("judges policy net_lines_added on the same resolution lines as the size gate in a merge in progress", async () => {
    commitFiles(dir, { ".karajan/policy.yml": POLICY_MAX_200 }, "add policy");

    const merge = prepareBaseConflict(dir, {
      baseFiles: { "src/upstream.js": linesOf(300, "MARKER_UP") },
    });
    expect(merge.conflicted).toBe(true);

    writeFile(path.join(dir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_BRANCH = 1;\n");
    gitAt(dir, "add", "src/shared.js");

    const within = await runStaged(dir, { commit_size: "warn" });
    expect(within).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);

    writeFile(path.join(dir, "src/shared.js"), linesOf(265, "MARKER_POL"));
    gitAt(dir, "add", "src/shared.js");

    const over = await runStaged(dir, { commit_size: "warn" });
    expect(over).toMatchObject({ exitCode: 1, r: { verdict: "rejected", reviewer: "policy" } });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(over.r.issues[0].description).toMatch(/\[loc-budget\][\s\S]*net_lines_added=2[56]\d\b/);
    expect(over.r.issues[0].description).not.toMatch(/net_lines_added=5[56]\d\b/);

    const lastDecision = readDecisions(dir).at(-1);
    expect(lastDecision).toMatchObject({ decision: "deny", chokepoint: "review" });
    expect(lastDecision.rule_ids).toContain("loc-budget");
  });

  it("does not relax the governance seal for an unsealed governance file brought in by MERGE_HEAD", async () => {
    commitFiles(dir, {
      ".karajan/policy.yml": POLICY_MAX_200,
      ".github/workflows/ci.yml": "name: MARKER_CI_BASE\n",
    }, "add policy and workflow");

    const merge = prepareBaseConflict(dir, {
      baseFiles: {
        "src/upstream.js": linesOf(300, "MARKER_UP"),
        ".github/workflows/ci.yml": "name: MARKER_CI_MAIN\n",
      },
    });
    expect(merge.conflicted).toBe(true);

    writeFile(path.join(dir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_BRANCH = 1;\n");
    gitAt(dir, "add", "src/shared.js");

    const denied = await runStaged(dir, { commit_size: "warn" });
    expect(denied).toMatchObject({ exitCode: 1, r: { verdict: "rejected", reviewer: "policy" } });
    expect(reviewMock).not.toHaveBeenCalled();
    const reasons = denied.r.issues.map((i) => i.description).join("\n");
    expect(reasons).toContain("defaults.governance.write");
    expect(reasons).not.toContain("loc-budget");

    const lastDecision = readDecisions(dir).at(-1);
    expect(lastDecision).toMatchObject({ decision: "deny", chokepoint: "review" });
    expect(lastDecision.rule_ids).toContain("defaults.governance.write");
  });

  it("does not relax the governance seal when the merge resolution modifies a governance file", async () => {
    commitFiles(dir, { ".karajan/policy.yml": POLICY_MAX_200 }, "add policy");

    const merge = prepareBaseConflict(dir, {
      baseFiles: { "src/upstream.js": linesOf(300, "MARKER_UP") },
    });
    expect(merge.conflicted).toBe(true);

    writeFile(path.join(dir, "src/shared.js"), "const MARKER_MAIN = 2;\nconst MARKER_BRANCH = 1;\n");
    writeFile(
      path.join(dir, ".karajan/policy.yml"),
      `${POLICY_MAX_200}# MARKER_POLICY_EDIT\n`,
    );
    gitAt(dir, "add", "src/shared.js", ".karajan/policy.yml");

    const denied = await runStaged(dir, { commit_size: "block" });
    expect(denied).toMatchObject({ exitCode: 1, r: { verdict: "rejected", reviewer: "policy" } });
    expect(reviewMock).not.toHaveBeenCalled();
    const reasons = denied.r.issues.map((i) => i.description).join("\n");
    expect(reasons).toContain("defaults.governance.write");
    expect(reasons).not.toContain("loc-budget");
  });
});
