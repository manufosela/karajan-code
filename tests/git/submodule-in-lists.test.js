// HU-6315: diff consumers read recorded moves; working-tree watchers also see dirt.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { stagedPaths, unstagedPaths, treeChanges } from "../../src/usage/tree-lines.js";
import { perCommitSize } from "../../src/commands/pr-size.js";
import { thirdPartyReview } from "../../src/review/third-party-review.js";
import { policyCommand } from "../../src/commands/policy.js";
import { cardSplitting } from "../../src/hu/card-split.js";
import { changedSince, treeSnapshot } from "../../src/hu/card-cycle.js";
import { assertBranchReady } from "../../src/git/pr-branch.js";
import { commitCommand } from "../../src/commands/commit.js";

vi.mock("../../src/hu/step-gate.js", () => ({ assertStep: vi.fn(async () => ({ legal: true })) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => ({ huId: "HU-6315" })) }));

let root, repo, sub, first, second;
const gitAt = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=MARKER_AUTHOR", "-c", "user.email=marker@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env: isolatedGitEnv(), stdio: "pipe" });
const git = (...args) => gitAt(repo, ...args);
const put = (dir, file, text) => { const target = path.join(dir, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); };
const move = () => gitAt(sub, "checkout", "-q", second);
const stage = () => git("add", "-f", "vendor");
const configure = (setting) => {
  if (setting === "gitmodules") { git("config", "-f", ".gitmodules", "submodule.vendor.ignore", "all"); git("add", ".gitmodules"); git("commit", "-qm", "ignore"); }
  else git("config", "diff.ignoreSubmodules", "all");
};
const lines = (n) => Array.from({ length: n }, (_, i) => `MARKER_LINE_${i}\n`).join("");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6315-"));
  repo = path.join(root, "repo"); const origin = path.join(root, "origin");
  fs.mkdirSync(repo); fs.mkdirSync(origin); gitAt(origin, "init", "-q");
  put(origin, "file.txt", "MARKER_FIRST\n"); gitAt(origin, "add", "."); gitAt(origin, "commit", "-qm", "first");
  first = gitAt(origin, "rev-parse", "HEAD").trim();
  put(origin, "file.txt", "MARKER_SECOND\n"); gitAt(origin, "commit", "-qam", "second");
  second = gitAt(origin, "rev-parse", "HEAD").trim();
  git("init", "-q", "-b", "main"); git("-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "vendor");
  sub = path.join(repo, "vendor"); gitAt(sub, "checkout", "-q", first); stage();
  put(repo, ".github/workflows/shrink-budget.yml", "name: budget\non: pull_request\njobs:\n  budget:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node kj.js pr-size --limit 200\n");
  put(repo, ".karajan/policy.yml", "version: 1\nroles:\n  coder:\n    write: { deny: ['vendor'], enforcement: deny }\n");
  git("add", ".github", ".karajan", ".gitmodules"); git("commit", "-qm", "base");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe.each(["gitmodules", "diff config"])("submodule lists with %s ignoring changes", (setting) => {
  beforeEach(() => configure(setting));

  it("names an unstaged and then staged commit move", () => {
    move();
    expect(unstagedPaths(repo)).toContain("vendor");
    expect(treeChanges(repo, "HEAD").map((c) => c.path)).toContain("vendor");
    stage();
    expect(stagedPaths(repo)).toContain("vendor");
    expect(unstagedPaths(repo)).not.toContain("vendor");
    expect(treeChanges(repo, "HEAD").map((c) => c.path)).toContain("vendor");
  });

  it("detects a coder editing only inside an ignored submodule", () => {
    const before = treeSnapshot(repo);
    put(sub, "file.txt", "MARKER_CODER_EDIT\n");
    expect(changedSince(repo, before)).toContain("vendor");
  });

  it("measures the committed move as plain git would", async () => {
    git("branch", "baseline"); move(); stage(); git("commit", "-qm", "move");
    const expected = git("-c", "diff.ignoreSubmodules=none", "diff", "--ignore-submodules=none", "--numstat", "baseline", "HEAD").trim();
    const [added, removed, file] = expected.split("\t");
    expect(file).toBe("vendor");
    const size = await perCommitSize({ projectDir: repo, base: "baseline" });
    expect(size.added).toBe(Number(added));
    expect(size.codeNet).toBe(Number(added) - Number(removed));
    expect(size.codeBudget).toBe(0);
  });

  it.each(["staged", "range"])("lets policy deny the submodule path in the %s diff", async (kind) => {
    git("branch", "baseline"); move(); stage();
    if (kind === "range") git("commit", "-qm", "move");
    const messages = []; const logger = { info: (m) => messages.push(m), warn: (m) => messages.push(m), error: (m) => messages.push(m) };
    const flags = { strict: true, ...(kind === "range" ? { range: "baseline...HEAD" } : {}) };
    const result = await policyCommand({ action: "check", config: { projectDir: repo }, flags, logger });
    expect(result).toBe(2);
    expect(messages.join("\n")).toContain("vendor");
  });

  it("sends the submodule commit change to the third-party reviewer", async () => {
    git("branch", "baseline"); move(); stage(); git("commit", "-qm", "move");
    const run = vi.fn(async () => ({ verdict: "approved", reviewer: "claude", issues: [], suggestions: [] }));
    await thirdPartyReview({ range: "baseline...HEAD", projectDir: repo, config: { roles: { reviewer: { provider: "claude" } } }, logger: { info() {}, warn() {} }, run,
      requirements: async () => [], security: async () => [], sonar: async () => ({}), repoDocs: async () => ({ files: [], omitted: [], text: "" }), hasStore: () => true }).catch(() => null);
    expect(run.mock.calls[0]?.[0].diff ?? "").toContain(`+Subproject commit ${second}`);
  });

  it("splits oversized work without putting dirty contents into either part", async () => {
    put(repo, "src/a.js", lines(150)); git("add", "src/a.js"); put(repo, "src/b.js", lines(120));
    put(sub, "file.txt", "MARKER_DIRTY\n");
    const dirtyParts = [stagedPaths(repo), unstagedPaths(repo)];
    expect(await cardSplitting(repo, dirtyParts[1])).toBe(true);
    expect(dirtyParts[0]).not.toContain("vendor");
    expect(dirtyParts[1]).not.toContain("vendor");
    gitAt(sub, "checkout", "--", "file.txt"); move();
    const movedParts = [stagedPaths(repo), unstagedPaths(repo)];
    expect(await cardSplitting(repo, movedParts[1])).toBe(true);
    expect(movedParts.flat().filter((p) => p === "vendor")).toHaveLength(1);
  });
});

describe.each(["none", "dirty", "untracked", "all"])("submodule ignore = %s", (setting) => {
  beforeEach(() => {
    if (setting !== "none") git("config", "-f", ".gitmodules", "submodule.vendor.ignore", setting);
    git("add", ".gitmodules");
    if (setting !== "none") git("commit", "-qm", "configure ignore");
  });

  it("respects the setting for tracked dirt but always names a recorded move once", () => {
    put(sub, "file.txt", "MARKER_DIRTY\n");
    const visible = setting === "none" || setting === "untracked";
    expect(unstagedPaths(repo).includes("vendor")).toBe(visible);
    expect(treeChanges(repo, "HEAD").filter((c) => c.path === "vendor")).toHaveLength(visible ? 1 : 0);
    gitAt(sub, "checkout", "--", "file.txt"); move();
    expect(unstagedPaths(repo).filter((p) => p === "vendor")).toHaveLength(1);
    expect(treeChanges(repo, "HEAD").filter((c) => c.path === "vendor")).toHaveLength(1);
    stage();
    expect(stagedPaths(repo).filter((p) => p === "vendor")).toHaveLength(1);
    expect(treeChanges(repo, "HEAD").filter((c) => c.path === "vendor")).toHaveLength(1);
  });

  it("detects only changes made since the cycle snapshot inside the submodule", () => {
    put(sub, "file.txt", "MARKER_BEFORE\n");
    const before = treeSnapshot(repo);
    expect(changedSince(repo, before)).not.toContain("vendor");
    put(sub, "file.txt", "MARKER_AFTER\n");
    expect(changedSince(repo, before)).toContain("vendor");
  });
});

describe.each(["none", "dirty"])("guards with submodule ignore = %s", (setting) => {
  beforeEach(() => {
    if (setting === "dirty") {
      git("config", "-f", ".gitmodules", "submodule.vendor.ignore", setting);
      git("add", ".gitmodules"); git("commit", "-qm", "ignore dirt");
    }
    git("checkout", "-qb", "work");
  });

  it("checks branch readiness using the configured treatment of dirt", async () => {
    put(sub, "file.txt", "MARKER_DIRTY\n");
    const ready = assertBranchReady({ projectDir: repo, base: "main" });
    if (setting === "dirty") await expect(ready).resolves.toEqual({ branch: "work" });
    else await expect(ready).rejects.toThrow(/vendor/);
  });

  it("checks partial staging using the configured treatment of dirt", async () => {
    move(); stage(); put(sub, "file.txt", "MARKER_DIRTY\n");
    const result = commitCommand({ config: { projectDir: repo }, flags: { card: "HU-6315" } });
    if (setting === "dirty") await expect(result).rejects.not.toThrow(/reviewed files have changes that are not staged/);
    else await expect(result).rejects.toThrow(/reviewed files have changes that are not staged: vendor/);
  });
});
