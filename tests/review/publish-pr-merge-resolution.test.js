import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { approvedVerdictOf, MARKER, publishPrReview } from "../../src/review/publish-pr.js";
import { diffHash, saveVerdict } from "../../src/review/verdict-store.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: isolatedGitEnv(), stdio: "pipe" });
const write = (file, value) => fs.writeFileSync(path.join(dir, file), value);
const commit = (message) => { git("add", "."); git("commit", "-qm", message); return git("rev-parse", "HEAD").trim(); };
const fakeRun = (oid, message, posted) => async (cmd, args, opts) => {
  if (cmd === "git") return runCommand(cmd, args, opts);
  if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify({ headRefOid: oid, baseRefName: "main", commits: [{ oid, messageHeadline: message }] }) };
  if (args.includes("POST")) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
  if (args[0] === "label") return { exitCode: 0, stdout: "" };
  return { exitCode: 0, stdout: "[]" };
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-publish-merge-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.test");
  write("shared.js", "const MARKER_INITIAL = 0;\n");
  commit("initial");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("publishes a merge resolution with Sonar evidence only for the resolution", async () => {
  git("checkout", "-qb", "feature");
  write("shared.js", "const MARKER_FEATURE = 1;\n");
  const head = commit("feature");
  git("checkout", "-q", "main");
  write("shared.js", "const MARKER_BASE = 2;\n");
  write("upstream.js", "const MARKER_UPSTREAM = 1;\n");
  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-q", "feature");
  try { git("merge", "--no-commit", "--no-ff", "main"); } catch { /* conflict is resolved below */ }
  write("shared.js", "const MARKER_FEATURE = 1;\nconst MARKER_BASE = 2;\nconst MARKER_RESOLUTION = 3;\n");
  git("add", "shared.js");
  const diff = git("diff", "--cached");
  await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", merge: { parents: [head, base] }, sonar: { ran: true, covered: ["shared.js"] } });
  git("commit", "-qm", "merge resolution");
  const oid = git("rev-parse", "HEAD").trim();
  const posted = [];
  const result = await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun(oid, "merge resolution", posted) });
  expect(result).toMatchObject({ published: true, commits: 1 });
  expect(posted.some((args) => args.join(" ").includes("sonar ok"))).toBe(true);
});

it("refuses an ordinary commit whose identical diff has a merge verdict", async () => {
  write("ordinary.js", "const MARKER_ORDINARY = 1;\n");
  const oid = commit("ordinary change");
  const diff = git("diff", `${oid}^`, oid);
  const parent = git("rev-parse", `${oid}^`).trim();
  await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", merge: { parents: [parent, oid] }, sonar: { ran: true, covered: ["ordinary.js"] } });
  const posted = [];
  await expect(publishPrReview({ projectDir: dir, pr: 42, run: fakeRun(oid, "ordinary change", posted) })).rejects.toThrow(new RegExp(`${oid.slice(0, 7)}.*ordinary change`));
  expect(posted).toHaveLength(0);
});

const verifyRun = (oid, message, body, gitOverride = null) => async (cmd, args, opts) => {
  if (cmd === "git") return gitOverride ? gitOverride(args, opts) : runCommand(cmd, args, opts);
  if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify({ headRefOid: oid, baseRefName: "main", commits: [{ oid, messageHeadline: message }] }) };
  if (args.includes("--jq") && args.some((arg) => arg.includes("/reviews"))) return { exitCode: 0, stdout: JSON.stringify({ body, author_association: "OWNER" }) };
  return { exitCode: 0, stdout: "[]" };
};

const mergeWithResolution = (file) => {
  git("checkout", "-qb", "feature");
  write("feature.js", "const MARKER_FEATURE = 1;\n");
  const head = commit("feature");
  git("checkout", "-q", "main");
  write("upstream.js", "const MARKER_UPSTREAM = 1;\n");
  const base = commit("base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-q", "feature");
  git("merge", "--no-commit", "--no-ff", "main");
  write(file, "MARKER_RESOLUTION\n");
  git("add", file);
  return { head, base, diff: git("diff", "--cached") };
};

it("verifies the published sonar n/a for a docs-only merge resolution", async () => {
  const { head, base, diff } = mergeWithResolution("CHANGELOG.md");
  await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", merge: { parents: [head, base] } });
  git("commit", "-qm", "merge resolution");
  const oid = git("rev-parse", "HEAD").trim();
  const posted = [];
  await publishPrReview({ projectDir: dir, pr: 42, run: fakeRun(oid, "merge resolution", posted) });
  const body = posted.flat().find((arg) => arg.startsWith("body=")).slice(5);
  expect(body).toContain(" · sonar n/a");
  expect(await verifyPrReview({ projectDir: dir, pr: 42, run: verifyRun(oid, "merge resolution", body) })).toMatchObject({ ok: true, problems: [] });
});

it("refuses a code merge resolution listed without Sonar proof", async () => {
  const { diff } = mergeWithResolution("resolution.js");
  git("commit", "-qm", "merge resolution");
  const oid = git("rev-parse", "HEAD").trim();
  const body = `${MARKER(oid)}\n- \`${oid.slice(0, 7)}\` merge resolution: approved by codex (diff ${diffHash(diff).slice(0, 12)}) · sonar n/a`;
  const result = await verifyPrReview({ projectDir: dir, pr: 42, run: verifyRun(oid, "merge resolution", body) });
  expect(result.ok).toBe(false);
  expect(result.problems.join(" ")).toMatch(/Sonar proof/i);
});

it("still refuses an ordinary code commit listed without Sonar proof", async () => {
  write("ordinary.js", "const MARKER_ORDINARY = 1;\n");
  const oid = commit("ordinary change");
  const diff = git("diff", `${oid}^`, oid);
  const body = `${MARKER(oid)}\n- \`${oid.slice(0, 7)}\` ordinary change: approved by codex (diff ${diffHash(diff).slice(0, 12)}) · sonar n/a`;
  const result = await verifyPrReview({ projectDir: dir, pr: 42, run: verifyRun(oid, "ordinary change", body) });
  expect(result.ok).toBe(false);
  expect(result.problems.join(" ")).toMatch(/Sonar proof/i);
});

it("does not accept a merge when Git cannot re-merge its parents", async () => {
  const { head, base, diff } = mergeWithResolution("CHANGELOG.md");
  await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", merge: { parents: [head, base] } });
  git("commit", "-qm", "merge resolution");
  const oid = git("rev-parse", "HEAD").trim();
  const body = `${MARKER(oid)}\n- \`${oid.slice(0, 7)}\` merge resolution: approved by codex (diff ${diffHash(diff).slice(0, 12)}) · sonar n/a`;
  const run = verifyRun(oid, "merge resolution", body, (args, opts) => args.includes("merge-tree") ? { exitCode: 128, stdout: "", stderr: "MARKER_GIT_FAILURE" } : runCommand("git", args, opts));
  let result;
  try { result = await verifyPrReview({ projectDir: dir, pr: 42, run }); } catch (error) { result = { ok: false, error }; }
  expect(result.ok).toBe(false);
});

it("approvedVerdictOf returns null when a commit has no verdict or a rejected verdict", async () => {
  write("a.js", "const MARKER_A = 1;\n");
  const missing = commit("missing verdict");
  write("b.js", "const MARKER_B = 1;\n");
  const rejected = commit("rejected verdict");
  await saveVerdict(dir, git("diff", `${rejected}^`, rejected), {
    verdict: "rejected",
    reviewer: "codex",
    issues: [{ id: "R-1", severity: "high", file: "b.js", line: 1, description: "MARKER_REJECTED" }],
  });
  expect(await approvedVerdictOf(dir, missing, runCommand)).toBeNull();
  expect(await approvedVerdictOf(dir, rejected, runCommand)).toBeNull();
});

it("approvedVerdictOf returns the verdict from the parent for an approved ordinary commit", async () => {
  write("ordinary.js", "const MARKER_ORDINARY_APPROVED = 1;\n");
  const oid = commit("approved ordinary");
  await saveVerdict(dir, git("diff", `${oid}^`, oid), { verdict: "approved", reviewer: "codex" });
  const approved = await approvedVerdictOf(dir, oid, runCommand);
  expect(approved).toMatchObject({ v: { verdict: "approved", reviewer: "codex" }, from: `${oid}^` });
});

it("approvedVerdictOf accepts a merge verdict only when its bound parents match the commit", async () => {
  const { head, base, diff } = mergeWithResolution("CHANGELOG.md");
  await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", merge: { parents: [head, base] } });
  git("commit", "-qm", "merge resolution");
  const oid = git("rev-parse", "HEAD").trim();
  const approved = await approvedVerdictOf(dir, oid, runCommand);
  expect(approved?.v).toMatchObject({ verdict: "approved", reviewer: "codex" });
  expect(approved?.from).not.toBe(`${oid}^`);

  git("checkout", "-qb", "other", head);
  write("extra.js", "const MARKER_EXTRA = 1;\n");
  const otherHead = commit("other head");
  git("merge", "--no-commit", "--no-ff", "main");
  write("CHANGELOG.md", "MARKER_RESOLUTION\n");
  git("add", "CHANGELOG.md");
  await saveVerdict(dir, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", merge: { parents: [otherHead, head] } });
  git("commit", "-qm", "wrong parents");
  const wrongOid = git("rev-parse", "HEAD").trim();
  expect(await approvedVerdictOf(dir, wrongOid, runCommand)).toBeNull();
});
