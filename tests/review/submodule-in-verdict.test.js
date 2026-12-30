// HU-6314: every verdict must bind to the recorded submodule commit, regardless of Git config.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const reviewer = vi.hoisted(() => vi.fn());
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...args) => reviewer(...args) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: async () => ({ rejection: null, note: null }) }));
const { reviewGateCommand } = await import("../../src/commands/review-gate.js");
const { diffHash, saveVerdict } = await import("../../src/review/verdict-store.js");
const { publishPrReview } = await import("../../src/review/publish-pr.js");
const { verifyPrReview } = await import("../../src/review/verify-pr.js");
const { runCommand } = await import("../../src/utils/process.js");
const { rangeVerdict } = await import("../../src/review/retry-findings.js");

let root, repo, sub, originalCwd, originalExit;
const gitAt = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env: isolatedGitEnv(), stdio: "pipe" });
const git = (...args) => gitAt(repo, ...args);
const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
const command = (flags) => reviewGateCommand({ config: { projectDir: repo }, flags });
const stageCommit = (sha) => { gitAt(sub, "checkout", "-q", sha); git("add", "-f", "vendor"); };
const settings = ["gitmodules", "submodule config", "diff config", "none"];
let first, second;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6314-"));
  repo = path.join(root, "repo"); const origin = path.join(root, "origin");
  fs.mkdirSync(repo); fs.mkdirSync(origin);
  gitAt(origin, "init", "-q");
  write(origin, "file.txt", "MARKER_FIRST\n"); gitAt(origin, "add", "."); gitAt(origin, "commit", "-qm", "first");
  first = gitAt(origin, "rev-parse", "HEAD").trim();
  write(origin, "file.txt", "MARKER_SECOND\n"); gitAt(origin, "commit", "-qam", "second");
  second = gitAt(origin, "rev-parse", "HEAD").trim();
  git("init", "-q"); git("-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "vendor");
  sub = path.join(repo, "vendor"); stageCommit(first);
  write(repo, "notes.txt", "MARKER_BASE\n"); git("add", "."); git("commit", "-qm", "base");
  originalCwd = process.cwd(); originalExit = process.exitCode; process.chdir(repo); process.exitCode = 0;
  reviewer.mockReset();
  reviewer.mockImplementation(async ({ diff, projectDir }) => saveVerdict(projectDir, diff, { verdict: "approved", reviewer: "codex", issues: [] }));
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { process.chdir(originalCwd); process.exitCode = originalExit; vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

function configure(setting) {
  if (setting === "gitmodules") { git("config", "-f", ".gitmodules", "submodule.vendor.ignore", "all"); git("add", ".gitmodules"); git("commit", "-qm", "ignore setting"); }
  if (setting === "submodule config") git("config", "submodule.vendor.ignore", "all");
  if (setting === "diff config") git("config", "diff.ignoreSubmodules", "all");
}
const review = () => command({ staged: true, sonar: false });
const check = () => command({ check: true });

describe("submodule commits in verdicts", () => {
  it.each(settings)("reviews and checks a staged submodule under %s, and rejects a later move", async (setting) => {
    configure(setting); stageCommit(second);
    await review();
    const diff = reviewer.mock.calls[0]?.[0].diff ?? "";
    expect(diff).toContain(`-Subproject commit ${first}`);
    expect(diff).toContain(`+Subproject commit ${second}`);
    expect((await check()).ok).toBe(true);
    const hash = diffHash(diff);
    git("commit", "-qm", "move submodule");
    const oid = git("rev-parse", "HEAD").trim();
    const posted = [];
    const info = { headRefOid: oid, commits: [{ oid, messageHeadline: "move submodule" }] };
    const run = async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(info) };
      if (args.includes("POST")) { if (args.some((a) => a.startsWith("body="))) posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args[0] === "label") return { exitCode: 0, stdout: "" };
      if (args.includes("--paginate")) return { exitCode: 0, stdout: posted.length ? JSON.stringify({ body: posted[0].find((a) => a.startsWith("body=")).slice(5), author_association: "OWNER" }) : "" };
      return { exitCode: 0, stdout: JSON.stringify(posted.length ? [{ body: posted[0].find((a) => a.startsWith("body=")).slice(5), author_association: "OWNER" }] : []) };
    };
    expect((await publishPrReview({ projectDir: repo, pr: 1, run })).published).toBe(true);
    expect(posted[0].join(" ")).toContain(hash.slice(0, 12));
    expect(await verifyPrReview({ projectDir: repo, pr: 1, run })).toMatchObject({ ok: true, problems: [] });
    stageCommit(first);
    expect((await check()).ok).toBe(false);
  });

  it.each(settings)("ignores dirty and untracked submodule contents under %s", async (setting) => {
    configure(setting); write(sub, "file.txt", "MARKER_DIRTY\n"); write(sub, "untracked.txt", "MARKER_UNTRACKED\n");
    write(repo, "notes.txt", "MARKER_CHANGED\n"); git("add", "notes.txt");
    await review();
    expect(reviewer.mock.calls[0]?.[0].diff).not.toContain("vendor");
    expect((await check()).ok).toBe(true);
  });

  it.each(["log", "diff"])("pins diff.submodule=%s to short form", async (format) => {
    git("config", "diff.submodule", format); stageCommit(second);
    await review();
    const diff = reviewer.mock.calls[0]?.[0].diff ?? "";
    expect(diff).toContain(`-Subproject commit ${first}`);
    expect(diff).toContain(`+Subproject commit ${second}`);
    expect(diff).not.toContain("MARKER_SECOND");
  });

  it("reviews a range despite diff.ignoreSubmodules=all", async () => {
    configure("diff config"); const base = git("rev-parse", "HEAD").trim();
    stageCommit(second); git("commit", "-qm", "move submodule");
    await command({ range: `${base}..HEAD`, sonar: false }).catch(() => null);
    expect(reviewer.mock.calls[0]?.[0].diff ?? "").toContain(`+Subproject commit ${second}`);
  });

  it("finds the rejection of a range moving an ignored submodule for retry", async () => {
    configure("diff config"); const base = git("rev-parse", "HEAD").trim();
    stageCommit(second); git("commit", "-qm", "move submodule");
    const range = `${base}..HEAD`;
    reviewer.mockImplementation(async ({ diff, projectDir, range: binding }) =>
      saveVerdict(projectDir, diff, { verdict: "rejected", reviewer: "codex", issues: [], range: binding }));
    await command({ range, sonar: false }).catch(() => null);
    expect(reviewer.mock.calls[0]?.[0].diff).toContain(`+Subproject commit ${second}`);
    expect((await rangeVerdict({ projectDir: repo, range })).verdict).toMatchObject({ verdict: "rejected", reviewer: "codex" });
  });

  it("still accepts a prior verdict for an ordinary staged diff", async () => {
    write(repo, "notes.txt", "MARKER_CHANGED\n"); git("add", "notes.txt");
    const plain = git("diff", "--cached");
    await saveVerdict(repo, plain, { verdict: "approved", reviewer: "codex", issues: [] });
    expect((await check()).ok).toBe(true);
    await review();
    expect(diffHash(reviewer.mock.calls[0][0].diff)).toBe(diffHash(plain));
  });
});
