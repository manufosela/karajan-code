// HU-5759: the per-commit range walk measures merges of more than two parents against a baseline of all of them.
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
import { mergeBaselineTree, remergedTree } from "../../src/review/range-commits.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const linesOf = (n, prefix = "MARKER_OCTOPUS") => `${Array.from({ length: n }, (_, i) => `${prefix}_${i}`).join("\n")}\n`;
const writeFile = (filePath, text) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
};

describe("kj review --range octopus merge baseline (HU-5759)", () => {
  let dir;
  const cwd0 = process.cwd();
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), stdio: "pipe" });
  const runGit = async (args) => {
    try {
      return { exitCode: 0, stdout: git(...args).toString(), stderr: "" };
    } catch (e) {
      return { exitCode: e.status ?? 1, stdout: e.stdout?.toString() ?? "", stderr: e.stderr?.toString() ?? "" };
    }
  };

  const commitFiles = (files, msg) => {
    for (const [rel, val] of Object.entries(files)) {
      writeFile(path.join(dir, rel), typeof val === "string" ? val : linesOf(val));
    }
    git("add", "--", ...Object.keys(files));
    git("commit", "-qm", msg);
    return git("rev-parse", "--short=7", "HEAD").toString().trim();
  };

  const parentsOf = (ref) => git("rev-list", "--parents", "-n", "1", ref).toString().trim().split(/\s+/).slice(1);

  const runRange = async (range, methodGates = {}) => {
    process.exitCode = 0;
    reviewMock.mockClear();
    seedRagLedger(dir, git("diff", "--name-only", range).toString().split("\n").filter(Boolean));
    const lines = [];
    const push = (...a) => lines.push(a.join(" "));
    const spies = [
      vi.spyOn(console, "log").mockImplementation(push),
      vi.spyOn(console, "warn").mockImplementation(push),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (lines.push(...String(chunk).split("\n").filter(Boolean)), true)),
    ];
    try {
      const r = await reviewGateCommand({
        config: { projectDir: dir, method_gates: methodGates },
        logger: { info: push, warn: push, error: push },
        flags: { range },
      });
      return { r, lines, out: lines.join("\n"), exitCode: process.exitCode };
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-octopus-")));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    git("config", "merge.conflictStyle", "merge");
    commitFiles({ "seed.txt": "MARKER_BASE\n" }, "base");
    process.chdir(dir);
    reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
  });

  afterEach(() => {
    process.chdir(cwd0);
    process.exitCode = 0;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("measures a clean 3-parent octopus merge at 0 lines and does not warn when the third parent brings over one commit budget", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();

    git("checkout", "-qb", "side1", base);
    commitFiles({ "src/side1.js": 100, "tests/app.test.js": 2 }, "side1 work");

    git("checkout", "-qb", "side2", base);
    commitFiles({ "src/side2-a.js": 120 }, "side2 first reviewed commit");
    commitFiles({ "src/side2-b.js": 120 }, "side2 second reviewed commit");

    git("checkout", "-q", "main");
    commitFiles({ "src/main.js": 50 }, "main work");
    git("merge", "-q", "--no-ff", "side1", "side2", "-m", "octopus merge side1 side2");
    const mergeSha = git("rev-parse", "--short=7", "HEAD").toString().trim();

    expect(parentsOf("HEAD")).toHaveLength(3);

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).not.toMatch(/partition the commit|over the 200-line limit|over the ~150 ideal/i);
    expect(warned.out).not.toContain(mergeSha);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(blocked.out).not.toMatch(/partition the commit|over the 200-line limit|over the ~150 ideal/i);
    expect(blocked.out).not.toContain(mergeSha);

    writeFile(
      path.join(dir, ".karajan", "policy.yml"),
      "version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: 200, enforcement: deny }\n",
    );
    const policed = await runRange(`${base}..HEAD`, {});
    expect(policed).toMatchObject({ exitCode: 0, r: { verdict: "approved", reviewer: "codex" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(policed.out).not.toContain(mergeSha);
  });

  it("measures a clean 4-parent octopus merge at 0 lines when the fourth parent brings over one commit budget", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();

    git("checkout", "-qb", "side1", base);
    commitFiles({ "src/side1.js": 40, "tests/app.test.js": 2 }, "side1 work");

    git("checkout", "-qb", "side2", base);
    commitFiles({ "src/side2.js": 40 }, "side2 work");

    git("checkout", "-qb", "side3", base);
    commitFiles({ "src/side3-a.js": 120 }, "side3 first reviewed commit");
    commitFiles({ "src/side3-b.js": 120 }, "side3 second reviewed commit");

    git("checkout", "-q", "main");
    commitFiles({ "src/main.js": 40 }, "main work");
    git("merge", "-q", "--no-ff", "side1", "side2", "side3", "-m", "octopus merge four parents");
    const mergeSha = git("rev-parse", "--short=7", "HEAD").toString().trim();

    expect(parentsOf("HEAD")).toHaveLength(4);

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).not.toMatch(/partition the commit|over the 200-line limit|over the ~150 ideal/i);
    expect(warned.out).not.toContain(mergeSha);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(blocked.out).not.toMatch(/partition the commit|over the 200-line limit|over the ~150 ideal/i);
    expect(blocked.out).not.toContain(mergeSha);
  });

  it("measures an octopus merge with extra changes by only what it adds beyond all parents", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();

    git("checkout", "-qb", "side1", base);
    commitFiles({ "src/side1.js": 100, "tests/app.test.js": 2 }, "side1 work");

    git("checkout", "-qb", "side2", base);
    commitFiles({ "src/side2-a.js": 120 }, "side2 first reviewed commit");
    commitFiles({ "src/side2-b.js": 120 }, "side2 second reviewed commit");

    git("checkout", "-q", "main");
    commitFiles({ "src/main.js": 50 }, "main work");
    git("merge", "-q", "--no-ff", "--no-commit", "side1", "side2");
    writeFile(path.join(dir, "src/extra.js"), linesOf(205, "MARKER_EXTRA"));
    git("add", "src/extra.js");
    git("commit", "-qm", "octopus merge with extra code");
    const mergeSha = git("rev-parse", "--short=7", "HEAD").toString().trim();

    expect(parentsOf("HEAD")).toHaveLength(3);

    const warned = await runRange(`${base}..HEAD`, {});
    expect(warned).toMatchObject({ exitCode: 0, r: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(warned.out).toContain(mergeSha);
    expect(warned.out).toMatch(/\b205\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
    expect(warned.out).not.toMatch(/\b445\b/);

    const blocked = await runRange(`${base}..HEAD`, { commit_size: "block" });
    expect(blocked).toMatchObject({ exitCode: 1, r: { verdict: "rejected" } });
    expect(["commit-size", "pr-size"]).toContain(blocked.r.reviewer);
    expect(reviewMock).not.toHaveBeenCalled();
    expect(blocked.out).toContain(mergeSha);
    expect(blocked.out).toMatch(/\b205\b[\s\S]*\b200\b[\s\S]*partition the commit/i);
    expect(blocked.out).not.toMatch(/\b445\b/);
  });

  it("mergeBaselineTree before commit matches remergedTree of the committed octopus merge (HU-5981)", async () => {
    const base = git("rev-parse", "HEAD").toString().trim();
    git("checkout", "-qb", "side1", base);
    commitFiles({ "src/side1.js": 20 }, "side1");
    git("checkout", "-qb", "side2", base);
    commitFiles({ "src/side2.js": 20 }, "side2");
    git("checkout", "-q", "main");
    commitFiles({ "src/main.js": 20 }, "main");

    const before = await mergeBaselineTree(runGit, "MARKER_STAGED_MERGE", ["main", "side1", "side2"]);
    git("merge", "-q", "--no-ff", "side1", "side2", "-m", "octopus merge");
    const mergeSha = git("rev-parse", "HEAD").toString().trim();
    const after = await remergedTree(runGit, mergeSha, parentsOf("HEAD").slice(2));

    expect(before).toMatch(/^[0-9a-f]{40,64}$/);
    expect(before).toBe(after);
  });

  it("mergeBaselineTree throws naming what is measured when a parent does not exist (HU-5981)", async () => {
    await expect(mergeBaselineTree(runGit, "MARKER_MISSING_PARENT", ["HEAD", "no-such-parent"]))
      .rejects.toThrow(/MARKER_MISSING_PARENT/);
  });
});
