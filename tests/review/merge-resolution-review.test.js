import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewer = vi.fn();
const sonar = vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] }));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...args) => reviewer(...args) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: (...args) => sonar(...args) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { parentsInRemoteBase } from "../../src/review/merge-scope.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6057: staged review of a base merge", () => {
  let dir;
  const originalCwd = process.cwd();
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  const commit = (files, message) => {
    for (const [file, content] of Object.entries(files)) write(file, content);
    git("add", "--", ...Object.keys(files));
    git("commit", "-qm", message);
  };
  const merge = ({ remote = true, conflict = true, extra = {} } = {}) => {
    git("checkout", "-qb", "feature");
    commit({ [conflict ? "src/shared.js" : "src/branch.js"]: "const MARKER_BRANCH = 1;\n" }, "feature");
    git("checkout", "-q", "main");
    commit({ ...(conflict ? { "src/shared.js": "const MARKER_BASE_CHANGE = 2;\n" } : {}), "src/other/upstream.js": "const MARKER_UPSTREAM = 1;\n", ...extra }, "base");
    if (remote) git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch (error) { if (!conflict) throw error; }
    if (conflict) {
      write("src/shared.js", "const MARKER_BRANCH = 1;\nconst MARKER_BASE_CHANGE = 2;\nconst MARKER_MANUAL = 3;\n");
      git("add", "src/shared.js");
    }
  };
  const run = async (flags = { staged: true }, config = {}) => {
    process.exitCode = 0;
    const output = [];
    const log = (...args) => output.push(args.join(" "));
    const spies = [vi.spyOn(console, "log").mockImplementation(log), vi.spyOn(console, "warn").mockImplementation(log), vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (output.push(String(chunk)), true))];
    try {
      const result = await reviewGateCommand({ config: { projectDir: dir, ...config }, logger: { info: log, warn: log, error: log }, flags });
      return { result, exitCode: process.exitCode, output: output.join("\n") };
    } finally { spies.forEach((spy) => spy.mockRestore()); }
  };
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6057-")));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    commit({ "src/shared.js": "const MARKER_INITIAL = 0;\n", "src/other/upstream.js": "const MARKER_ORIGINAL = 0;\n" }, "initial");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    process.chdir(dir);
    vi.clearAllMocks();
    reviewer.mockImplementation(async ({ projectDir, diff, sonar: evidence, rag, ui, merge }) => saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "codex", issues: [], sonar: evidence, rag, ui, ...(merge ? { merge } : {}) }));
  });
  afterEach(() => {
    process.chdir(originalCwd);
    process.exitCode = 0;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("sends only the conflict resolution to the reviewer and scopes Sonar and RAG to that file", async () => {
    merge();
    seedRagLedger(dir, ["src/shared.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    const input = reviewer.mock.calls[0][0];
    expect(input.merge).toEqual({ parents: [git("rev-parse", "HEAD").trim(), git("rev-parse", "MERGE_HEAD").trim()] });
    expect(input.rendered).toContain("MARKER_MANUAL");
    expect(input.rendered).not.toContain("MARKER_UPSTREAM");
    expect(sonar.mock.calls[0][0].stagedFiles).toEqual(["src/shared.js"]);
  });

  it("requires RAG for a manual edit to a file without a conflict and sends that edit to the reviewer", async () => {
    merge();
    write("src/other/upstream.js", "const MARKER_UPSTREAM = 1;\nconst MARKER_MANUAL_OTHER = 4;\n");
    git("add", "src/other/upstream.js");
    seedRagLedger(dir, ["src/shared.js"]);
    const missing = await run();
    expect(missing.result).toMatchObject({ verdict: "rejected", reviewer: "rag-first" });
    expect(reviewer).not.toHaveBeenCalled();
    seedRagLedger(dir, ["src/shared.js", "src/other/upstream.js"]);
    const covered = await run();
    expect(covered.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL_OTHER");
  });

  it("binds approval and its evidence to the entire exact staged diff for --check", async () => {
    merge();
    seedRagLedger(dir, ["src/shared.js"]);
    const reviewed = await run();
    const checked = await run({ check: true });
    expect(reviewed.result.verdict).toBe("approved");
    expect(checked.exitCode).toBe(0);
    write("src/shared.js", "const MARKER_LATER = 5;\n");
    git("add", "src/shared.js");
    const changed = await run({ check: true });
    expect(changed.exitCode).not.toBe(0);
  });

  it("reviews the whole staged diff when the merge parent is outside the remote base", async () => {
    merge({ remote: false });
    seedRagLedger(dir, ["src/shared.js", "src/other/upstream.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].merge == null).toBe(true);
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL");
  });

  it.each([true, false])("refuses an oversized merge resolution without proposing a split (parent in remote: %s)", async (remote) => {
    merge({ remote });
    const files = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`docs/resolution${i}.md`, `MARKER_RESOLUTION_${i} ${"x".repeat(7000)}\n`]));
    for (const [file, content] of Object.entries(files)) write(file, content);
    git("add", "--", ...Object.keys(files));
    seedRagLedger(dir, ["src/shared.js", ...Object.keys(files)]);
    const before = git("diff", "--cached");
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(reviewer).not.toHaveBeenCalled();
    expect(result.output).not.toMatch(/git restore --staged/i);
    expect(await loadVerdict(dir, diffHash(before))).toBeFalsy();
    expect(git("diff", "--cached")).toBe(before);
  });

  it("names a merge resolution file that cannot fit alone", async () => {
    merge();
    write("src/shared.js", `${Array.from({ length: 150 }, (_, i) => `// MARKER_RESOLUTION_${i} ${"x".repeat(1000)}`).join("\n")}\n`);
    git("add", "src/shared.js");
    seedRagLedger(dir, ["src/shared.js"]);
    const before = git("diff", "--cached");
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("src/shared.js");
    expect(reviewer).not.toHaveBeenCalled();
    expect(git("diff", "--cached")).toBe(before);
  });

  it("approves an automatic base merge without calling the reviewer and accepts it at commit time", async () => {
    merge({ conflict: false });
    seedRagLedger(dir, []);
    const result = await run();
    const checked = await run({ check: true });
    expect(result.result.verdict).toBe("approved");
    expect(result.output).toMatch(/nothing.*(hand|manual)|(hand|manual).*nothing/i);
    expect(reviewer).not.toHaveBeenCalled();
    expect(checked.exitCode).toBe(0);
  });

  it("continues to send the staged diff to the reviewer when there is no merge", async () => {
    write("src/ordinary.js", "const MARKER_ORDINARY = 1;\n");
    git("add", "src/ordinary.js");
    seedRagLedger(dir, ["src/ordinary.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_ORDINARY");
  });

  for (const conflict of [false, true]) {
    it(`does not reuse a ${conflict ? "resolution" : "automatic merge"} verdict after aborting the merge`, async () => {
      merge({ conflict });
      const parents = [git("rev-parse", "HEAD").trim(), git("rev-parse", "MERGE_HEAD").trim()];
      const diff = git("diff", "--cached");
      seedRagLedger(dir, conflict ? ["src/shared.js"] : []);
      const reviewed = await run();
      const stored = await loadVerdict(dir, diffHash(diff));
      const duringMerge = await run({ check: true });
      expect(reviewed.result.verdict).toBe("approved");
      expect(stored.merge).toEqual({ parents });
      expect(duringMerge.exitCode).toBe(0);
      git("merge", "--abort");
      execFileSync("git", ["-C", dir, "apply", "--index", "-"], { input: diff, env: isolatedGitEnv() });
      expect(git("diff", "--cached")).toBe(diff);
      seedRagLedger(dir, conflict ? ["src/shared.js", "src/other/upstream.js"] : ["src/other/upstream.js"]);
      const checked = await run({ check: true });
      expect(checked.exitCode).not.toBe(0);
      expect(checked.output).toMatch(/verdict.*merge|merge.*verdict/i);
      reviewer.mockClear();
      const ordinary = await run();
      expect(ordinary.result.verdict).toBe("approved");
      expect(reviewer).toHaveBeenCalledTimes(1);
      const ordinaryVerdict = await loadVerdict(dir, diffHash(diff));
      expect(ordinaryVerdict).not.toHaveProperty("merge");
    });
  }

  it("does not let many base files consume the review scope", async () => {
    const extra = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/base${i}.js`, `const MARKER_BASE_${i} = ${i};\n`]));
    merge({ extra });
    seedRagLedger(dir, ["src/shared.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL");
    expect(reviewer.mock.calls[0][0].rendered).not.toContain("MARKER_BASE_11");
  });

  it("blocks a secret-shaped value added by hand before invoking the reviewer", async () => {
    merge();
    const value = ["gh", "p_", "A1b2".repeat(9)].join("");
    write("src/shared.js", `const MARKER_MANUAL = "${value}";\n`);
    git("add", "src/shared.js");
    seedRagLedger(dir, ["src/shared.js"]);
    const result = await run();
    expect(result.result).toMatchObject({ verdict: "rejected", reviewer: "privacy" });
    expect(reviewer).not.toHaveBeenCalled();
  });

  it("does not block a secret-shaped value brought only by the base", async () => {
    const value = ["gh", "p_", "A1b2".repeat(9)].join("");
    merge({ extra: { "src/base-value.js": `const MARKER_BASE_VALUE = "${value}";\n` } });
    seedRagLedger(dir, ["src/shared.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer).toHaveBeenCalledTimes(1);
    expect(reviewer.mock.calls[0][0].rendered).not.toContain(value);
  });

  it("sends a manually removed base line from a non-conflicting file to the reviewer", async () => {
    merge();
    write("src/other/upstream.js", "");
    git("add", "src/other/upstream.js");
    seedRagLedger(dir, ["src/shared.js", "src/other/upstream.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("-const MARKER_UPSTREAM = 1;");
  });

  it("reviews the whole staged diff when the remote base ref is missing", async () => {
    merge();
    git("update-ref", "-d", "refs/remotes/origin/main");
    seedRagLedger(dir, ["src/shared.js", "src/other/upstream.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_UPSTREAM");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL");
  });

  it("excludes a file deleted only by the base from the review of a manual edit", async () => {
    git("checkout", "-qb", "feature");
    commit({ "src/branch.js": "const MARKER_BRANCH = 1;\n" }, "feature");
    git("checkout", "-q", "main");
    git("rm", "src/other/upstream.js");
    git("commit", "-qm", "base deletion");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-q", "feature");
    git("merge", "--no-commit", "--no-ff", "main");
    write("src/shared.js", "const MARKER_INITIAL = 0;\nconst MARKER_MANUAL = 3;\n");
    git("add", "src/shared.js");
    seedRagLedger(dir, ["src/shared.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].rendered).toContain("MARKER_MANUAL");
    expect(reviewer.mock.calls[0][0].rendered).not.toContain("src/other/upstream.js");
  });
});

describe("parentsInRemoteBase", () => {
  it("rejects two parents when only one is contained in the base", async () => {
    const run = vi.fn(async (args) => ({ exitCode: args.includes("MARKER_OUTSIDE") ? 1 : 0 }));
    const result = await parentsInRemoteBase({ parents: ["MARKER_INSIDE", "MARKER_OUTSIDE"], base: "main", run });
    expect(result).toBe(false);
    expect(run).toHaveBeenCalledWith(["merge-base", "--is-ancestor", "MARKER_OUTSIDE", "refs/remotes/origin/main"]);
  });

  it("rejects an empty parent list", async () => {
    const run = vi.fn(async () => ({ exitCode: 0 }));
    expect(await parentsInRemoteBase({ parents: [], base: "main", run })).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects a git error distinct from the ordinary not-ancestor result", async () => {
    const run = vi.fn(async (args) => ({ exitCode: args[0] === "merge-base" ? 128 : 0 }));
    expect(await parentsInRemoteBase({ parents: ["MARKER_PARENT"], base: "main", run })).toBe(false);
  });
});
