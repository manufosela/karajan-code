// HU-5937, delivery 2 of 5 (ADR 0090): branch readiness, rebase/merge onto fresh base,
// uncovered commits after rebase/merge, and privacy-checked push without force or --no-verify.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertBranchReady, bringBase, pushBranch, pushReviewedBranch, uncoveredCommits } from "../../src/git/pr-branch.js";
import { renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { canonicalPayload } from "../../src/harden/phone-sign.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { rangeBinding } from "../../src/review/range-commits.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const IDENTITY = { name: "KJ Identity", email: "kj-id@example.test" };
const HUMAN_ENV = { GIT_AUTHOR_NAME: "Human Author", GIT_AUTHOR_EMAIL: "human@example.test", GIT_COMMITTER_NAME: "Human Author", GIT_COMMITTER_EMAIL: "human@example.test" };
const HOOK = ".karajan/hooks/pre-commit";
const GENERATION = { profile: "standard", cmds: {}, baseBranch: "main", globalHooksDir: "$HOME/.git-hooks" };

let root, originDir, repoDir, otherDir;

const gitIn = (dir, args, extraEnv = {}) =>
  execFileSync("git", ["-C", dir, ...args], { env: { ...isolatedGitEnv(), ...extraEnv }, encoding: "utf8", stdio: "pipe" });

const refSha = (dir, ref = "HEAD") => gitIn(dir, ["rev-parse", ref]).trim();
const diffOf = (sha) => gitIn(repoDir, ["diff", `${sha}^`, sha]);

const commitIn = (dir, message, entries, env = HUMAN_ENV) => {
  for (const [file, content] of Object.entries(entries)) {
    const abs = join(dir, file);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  gitIn(dir, ["add", ...Object.keys(entries)]);
  gitIn(dir, ["commit", "-qm", message], env);
  return refSha(dir);
};

const advanceOriginMain = (message, entries) => {
  gitIn(otherDir, ["pull", "--ff-only", "-q", "origin", "main"]);
  const sha = commitIn(otherDir, message, entries);
  gitIn(otherDir, ["push", "-q", "origin", "main"]);
  return sha;
};

const installHook = (dir, name, script) => { const p = join(dir, ".git", "hooks", name); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); };

const commitSignedSeal = (dir, phone) => {
  const hook = renderCanonicalHook("pre-commit", GENERATION);
  const files = [{ file: HOOK, sha256: createHash("sha256").update(hook).digest("hex") }];
  const challenge = { cid: "c1", nonce: "n1", project: "demo", v: 2, kjVersion: "9.9.9", issuedMs: 1, expiresMs: 2 };
  const sig = sign(null, Buffer.from(canonicalPayload({ ...challenge, files })), phone.privateKey).toString("base64");
  const provenance = { kj_version: "9.9.9", generation: GENERATION, files, signature: { ...challenge, signer: phone.publicKey, signature: sig } };
  return commitIn(dir, "chore(harden): sealed", { [HOOK]: hook, [PROVENANCE_FILE]: JSON.stringify(provenance) });
};

const setupFeatureRepo = ({ withRoster = false, files = {} } = {}) => {
  let phone = null;
  const seed = { "base.js": "export const base = 1;\n", ...files };
  if (withRoster) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    phone = { privateKey, publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") };
    seed[PROVENANCE_FILE] = '{"kj_version":"1.0.0","files":[]}';
    seed[".karajan/supervisor-signers.json"] = JSON.stringify({ signers: [{ publicKey: phone.publicKey }] });
    seed[".karajan/security-level.json"] = '{"level":"max"}';
  }
  commitIn(repoDir, "chore: base", seed);
  gitIn(repoDir, ["push", "-q", "-u", "origin", "main"]);
  gitIn(otherDir, ["clone", "-q", originDir, "."]);
  gitIn(repoDir, ["checkout", "-qb", "feat/demo"]);
  return phone;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-pr-branch-"));
  [originDir, repoDir, otherDir] = ["origin.git", "repo", "other"].map((d) => join(root, d));
  mkdirSync(originDir);
  mkdirSync(otherDir);
  gitIn(originDir, ["init", "--bare", "-q", "-b", "main"]);
  gitIn(root, ["clone", "-q", originDir, repoDir]);
  for (const [k, v] of [["GIT_CONFIG_GLOBAL", "/dev/null"], ["GIT_CONFIG_SYSTEM", "/dev/null"], ["GIT_CONFIG_NOSYSTEM", "1"], ["KJ_PRIVACY_CONFIG", join(root, "no-privacy.yml")]]) vi.stubEnv(k, v);
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; rmSync(root, { recursive: true, force: true }); });

describe("assertBranchReady", () => {
  it("returns { branch } on a clean feature branch and ignores untracked files", async () => {
    setupFeatureRepo();
    writeFileSync(join(repoDir, "untracked.txt"), "MARKER_UNTRACKED\n");
    expect(await assertBranchReady({ projectDir: repoDir, base: "main" })).toEqual({ branch: "feat/demo" });
  });
  it("refuses on the base branch and on a detached HEAD", async () => {
    setupFeatureRepo();
    gitIn(repoDir, ["checkout", "-q", "main"]);
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/main/);
    gitIn(repoDir, ["checkout", "-q", "--detach", "HEAD"]);
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/detached/i);
  });
  it("refuses with staged or unstaged changes in tracked files and names them", async () => {
    setupFeatureRepo();
    writeFileSync(join(repoDir, "base.js"), "export const base = 2;\n");
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/base\.js/);
    gitIn(repoDir, ["add", "base.js"]);
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/base\.js/);
  });
  it("refuses when a merge or a rebase is in progress", async () => {
    setupFeatureRepo();
    commitIn(repoDir, "feat: ours", { "base.js": "export const ours = 1;\n" });
    const other = advanceOriginMain("main: theirs", { "base.js": "export const theirs = 2;\n" });
    gitIn(repoDir, ["fetch", "-q", "origin"]);
    expect(() => gitIn(repoDir, ["merge", other], HUMAN_ENV)).toThrow();
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/merge/i);
    gitIn(repoDir, ["merge", "--abort"]);
    expect(() => gitIn(repoDir, ["rebase", "origin/main"], HUMAN_ENV)).toThrow();
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/rebase/i);
  });
  it("handles branch/tag name collisions and rejects non-branch symbolic HEAD", async () => {
    setupFeatureRepo();
    gitIn(repoDir, ["tag", "feat/demo"]);
    expect(await assertBranchReady({ projectDir: repoDir, base: "main" })).toEqual({ branch: "feat/demo" });
    gitIn(repoDir, ["checkout", "-q", "main"]);
    gitIn(repoDir, ["tag", "main"]);
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/main/);
    gitIn(repoDir, ["symbolic-ref", "HEAD", "refs/kj/odd"]);
    await expect(assertBranchReady({ projectDir: repoDir, base: "main" })).rejects.toThrow(/detached|branch/i);
  });
});

describe("bringBase", () => {
  it("does nothing and returns { moved: 'none' } when origin/base has nothing new", async () => {
    setupFeatureRepo();
    const head = commitIn(repoDir, "feat: work", { "feat.js": "export const f = 1;\n" });
    expect(await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY })).toEqual({ moved: "none" });
    expect(refSha(repoDir)).toBe(head);
  });
  it("rebases an unpushed linear branch onto fetched origin/base, keeping author, setting committer to identity, and running hooks", async () => {
    setupFeatureRepo();
    commitIn(repoDir, "feat: work", { "feat.js": "export const f = 1;\n" });
    const upstream = advanceOriginMain("main: ahead", { "up.js": "export const u = 1;\n" });
    const hookLog = join(root, "rebase-hook.log");
    installHook(repoDir, "pre-rebase", `echo MARKER_PRE_REBASE >> "${hookLog}"`);
    const res = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    expect(res).toEqual({ moved: "rebase" });
    expect(refSha(repoDir, "HEAD^")).toBe(upstream);
    expect(gitIn(repoDir, ["log", "-n", "1", "--format=%an <%ae> | %cn <%ce>"]).trim()).toBe("Human Author <human@example.test> | KJ Identity <kj-id@example.test>");
    expect(readFileSync(hookLog, "utf8")).toContain("MARKER_PRE_REBASE");
  });
  it("merges without fast-forward when the branch is already on origin, keeping pushed SHAs and using identity", async () => {
    setupFeatureRepo();
    const pushed = commitIn(repoDir, "feat: pushed", { "feat.js": "export const f = 1;\n" });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    const upstream = advanceOriginMain("main: ahead", { "up.js": "export const u = 1;\n" });
    const res = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    expect(res).toEqual({ moved: "merge" });
    expect(gitIn(repoDir, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1)).toEqual([pushed, upstream]);
    expect(gitIn(repoDir, ["log", "-n", "1", "--format=%an <%ae> | %cn <%ce>"]).trim()).toBe("KJ Identity <kj-id@example.test> | KJ Identity <kj-id@example.test>");
  });
  it("merges instead of rebasing when an unpushed branch already has merge commits", async () => {
    setupFeatureRepo();
    commitIn(repoDir, "feat: one", { "feat.js": "export const f = 1;\n" });
    const mid = advanceOriginMain("main: mid", { "mid.js": "export const m = 1;\n" });
    gitIn(repoDir, ["fetch", "-q", "origin"]);
    gitIn(repoDir, ["merge", "--no-ff", "--no-edit", mid], HUMAN_ENV);
    const tip = commitIn(repoDir, "feat: two", { "feat2.js": "export const f2 = 2;\n" });
    const latest = advanceOriginMain("main: latest", { "late.js": "export const l = 1;\n" });
    const res = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    expect(res).toEqual({ moved: "merge" });
    expect(gitIn(repoDir, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1)).toEqual([tip, latest]);
  });
  it.each(["rebase", "merge"])("aborts a %s conflict cleanly, restores state, and names files plus person/coder resolution", async (mode) => {
    setupFeatureRepo();
    const head = commitIn(repoDir, "feat: conflict", { "conflict.js": "export const side = 'ours';\n" });
    if (mode === "merge") gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    advanceOriginMain("main: conflict", { "conflict.js": "export const side = 'theirs';\n" });
    const err = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("conflict.js");
    expect(err.message).toMatch(/(?:person|coder)/i);
    expect(err.message).toMatch(/resolv/i);
    expect(refSha(repoDir)).toBe(head);
    expect(gitIn(repoDir, ["status", "--porcelain"]).trim()).toBe("");
    expect(readFileSync(join(repoDir, "conflict.js"), "utf8")).toBe("export const side = 'ours';\n");
    expect(existsSync(join(repoDir, ".git", "MERGE_HEAD"))).toBe(false);
    expect(existsSync(join(repoDir, ".git", "rebase-merge"))).toBe(false);
  });
  it("updates stale refs/remotes/origin/main and rebases when remote.origin.fetch excludes base, and uncoveredCommits/pushBranch read the updated ref", async () => {
    setupFeatureRepo();
    gitIn(repoDir, ["config", "remote.origin.fetch", "+refs/heads/feat/other:refs/remotes/origin/feat/other"]);
    const privacyFile = join(root, "privacy.yml");
    writeFileSync(privacyFile, 'personal:\n  - "MARKER_UPSTREAM_DATUM"\n');
    vi.stubEnv("KJ_PRIVACY_CONFIG", privacyFile);
    commitIn(repoDir, "feat: work", { "feat.js": "export const f = 1;\n" });
    const upstream = advanceOriginMain("main: ahead", { "up.js": 'export const u = "MARKER_UPSTREAM_DATUM";\n' });
    const res = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    expect(res).toEqual({ moved: "rebase" });
    expect(refSha(repoDir, "refs/remotes/origin/main")).toBe(upstream);
    expect(refSha(repoDir, "HEAD^")).toBe(upstream);
    const rebasedHead = refSha(repoDir);
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([{ sha: rebasedHead, header: "feat: work" }]);
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(rebasedHead);
  });
  it("merges instead of rebasing a pushed branch under a narrowed refspec that writes no tracking ref for it", async () => {
    setupFeatureRepo();
    gitIn(repoDir, ["config", "remote.origin.fetch", "+refs/heads/feat/other:refs/remotes/origin/feat/other"]);
    const pushed = commitIn(repoDir, "feat: pushed", { "feat.js": "export const f = 1;\n" });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    expect(() => gitIn(repoDir, ["rev-parse", "--verify", "refs/remotes/origin/feat/demo"])).toThrow();
    const upstream = advanceOriginMain("main: ahead", { "up.js": "export const u = 1;\n" });
    const res = await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    expect(res).toEqual({ moved: "merge" });
    expect(gitIn(repoDir, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1)).toEqual([pushed, upstream]);
  });
  it("leaves other local branches in the rebased range untouched even when rebase.updateRefs is true", async () => {
    setupFeatureRepo();
    gitIn(repoDir, ["config", "rebase.updateRefs", "true"]);
    const c1 = commitIn(repoDir, "feat: one", { "a.js": "export const a = 1;\n" });
    gitIn(repoDir, ["branch", "feat/other", c1]);
    commitIn(repoDir, "feat: two", { "b.js": "export const b = 2;\n" });
    advanceOriginMain("main: ahead", { "up.js": "export const u = 1;\n" });
    expect(await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY })).toEqual({ moved: "rebase" });
    expect(refSha(repoDir, "refs/heads/feat/other")).toBe(c1);
  });
});

describe("uncoveredCommits", () => {
  it("lists commits without an approved exact-diff verdict oldest first, excluding approved, clean merges, and signed seals", async () => {
    const phone = setupFeatureRepo({ withRoster: true });
    const c1 = commitIn(repoDir, "feat: approved", { "a.js": "export const a = 1;\n" });
    await saveVerdict(repoDir, diffOf(c1), { verdict: "approved", reviewer: "codex" });
    const upstream = advanceOriginMain("main: clean", { "up.js": "export const u = 1;\n" });
    gitIn(repoDir, ["fetch", "-q", "origin"]);
    gitIn(repoDir, ["merge", "--no-ff", "--no-edit", upstream], HUMAN_ENV);
    const c2 = commitIn(repoDir, "feat: rejected", { "b.js": "export const b = 2;\n" });
    await saveVerdict(repoDir, diffOf(c2), { verdict: "rejected", reviewer: "codex" });
    const c3 = commitIn(repoDir, "fix: unreviewed", { "c.js": "export const c = 3;\n" });
    commitSignedSeal(repoDir, phone);
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([{ sha: c2, header: "feat: rejected" }, { sha: c3, header: "fix: unreviewed" }]);
  });
  it("flags a rebased commit whose diff changed while keeping one whose diff stayed identical", async () => {
    const baseLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    setupFeatureRepo({ files: { "shared.js": `${baseLines.join("\n")}\n` } });
    const touched = commitIn(repoDir, "feat: shared", { "shared.js": `${[...baseLines.slice(0, -1), "feat"].join("\n")}\n` });
    await saveVerdict(repoDir, diffOf(touched), { verdict: "approved", reviewer: "codex" });
    const intact = commitIn(repoDir, "feat: separate", { "separate.js": "export const s = 1;\n" });
    await saveVerdict(repoDir, diffOf(intact), { verdict: "approved", reviewer: "codex" });
    advanceOriginMain("main: shared context", { "shared.js": `upstream\n${baseLines.join("\n")}\n` });
    await bringBase({ projectDir: repoDir, base: "main", identity: IDENTITY });
    const rebasedTouched = refSha(repoDir, "HEAD~1");
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([{ sha: rebasedTouched, header: "feat: shared" }]);
  });
  it("requires a merge-bound verdict on a merge conflict resolution", async () => {
    setupFeatureRepo();
    const ours = commitIn(repoDir, "feat: approved", { "shared.js": "ours\n" });
    await saveVerdict(repoDir, diffOf(ours), { verdict: "approved", reviewer: "codex" });
    const theirs = advanceOriginMain("main: theirs", { "shared.js": "theirs\n" });
    gitIn(repoDir, ["fetch", "-q", "origin"]);
    expect(() => gitIn(repoDir, ["merge", "--no-commit", "--no-ff", theirs], HUMAN_ENV)).toThrow();
    writeFileSync(join(repoDir, "shared.js"), "ours\ntheirs\nresolved\n");
    gitIn(repoDir, ["add", "shared.js"]);
    const mergeDiff = gitIn(repoDir, ["diff", "--cached"]);
    gitIn(repoDir, ["commit", "-qm", "merge: resolved"], HUMAN_ENV);
    const mergeSha = refSha(repoDir);
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([{ sha: mergeSha, header: "merge: resolved" }]);
    await saveVerdict(repoDir, mergeDiff, { verdict: "approved", reviewer: "codex", merge: { parents: [ours, theirs] } });
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([]);
  });
  const sv = (d, e = {}) => saveVerdict(repoDir, d, { verdict: "approved", reviewer: "codex", ...e });
  const u = () => uncoveredCommits({ projectDir: repoDir, base: "main" });
  const ci = (m, f) => commitIn(repoDir, m, f);
  it("drops rejected on approved range", async () => {
    setupFeatureRepo(); const [c1, c2] = [ci("f1", { "a.js": "a=1\n" }), ci("f2", { "a.js": "a=2\n" })];
    await sv(diffOf(c1), { verdict: "rejected" }); await sv(diffOf(c2));
    const [d, e] = [gitIn(repoDir, ["diff", `${c1}^..${c2}`]), [{ sha: c1, header: "f1" }]];
    expect(await u()).toEqual(e); await sv(d, { verdict: "rejected" }); expect(await u()).toEqual(e);
    await sv(d); expect(await u()).toEqual(e);
    await sv(d, { range: await rangeBinding(async (a) => gitIn(repoDir, a), `${c1}^..${c2}`) });
    expect(await u()).toEqual([]);
  });
  it("keeps unreviewed on revert", async () => {
    setupFeatureRepo(); const c1 = ci("u", { "t.js": "t=1\n" });
    gitIn(repoDir, ["rm", "-q", "t.js"]); gitIn(repoDir, ["commit", "-qm", "rv"], HUMAN_ENV);
    await sv(diffOf(refSha(repoDir))); await sv(diffOf(ci("o", { "o.js": "o=1\n" })));
    expect(await u()).toEqual([{ sha: c1, header: "u" }]);
  });
  it("lists a child whose dates are older than its parent's after that parent", async () => {
    setupFeatureRepo();
    const newer = { ...HUMAN_ENV, GIT_AUTHOR_DATE: "2026-06-02T00:00:00Z", GIT_COMMITTER_DATE: "2026-06-02T00:00:00Z" };
    const older = { ...HUMAN_ENV, GIT_AUTHOR_DATE: "2026-06-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-06-01T00:00:00Z" };
    const parent = commitIn(repoDir, "feat: parent", { "p.js": "export const p = 1;\n" }, newer);
    const child = commitIn(repoDir, "feat: child", { "c.js": "export const c = 1;\n" }, older);
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main" })).toEqual([
      { sha: parent, header: "feat: parent" },
      { sha: child, header: "feat: child" },
    ]);
  });

  it("accepts a rejected commit covered by an empty-net-diff range approval for push, and rejects another binding or non-descendant end", async () => {
    setupFeatureRepo();
    const c1 = ci("feat: add", { "a.js": "a=1\n" });
    gitIn(repoDir, ["rm", "-q", "a.js"]);
    gitIn(repoDir, ["commit", "-qm", "fix: remove"], HUMAN_ENV);
    const c2 = refSha(repoDir);
    expect(gitIn(repoDir, ["diff", `${c1}^..${c2}`])).toBe("");
    await sv(diffOf(c1), { verdict: "rejected" });
    await sv(diffOf(c2));

    expect(await u()).toEqual([{ sha: c1, header: "feat: add" }]);
    await sv("");
    expect(await u()).toEqual([{ sha: c1, header: "feat: add" }]);

    const mainSha = refSha(repoDir, "main");
    gitIn(repoDir, ["checkout", "-qb", "side", "main"]);
    const sideSha = ci("side: commit", { "side.js": "s=1\n" });
    gitIn(repoDir, ["checkout", "-q", "feat/demo"]);
    await sv("", { range: { from: mainSha, to: sideSha } });
    expect(await u()).toEqual([{ sha: c1, header: "feat: add" }]);

    const c3 = ci("feat: c3", { "c.js": "c=1\n" });
    gitIn(repoDir, ["rm", "-q", "c.js"]);
    gitIn(repoDir, ["commit", "-qm", "fix: rm c3"], HUMAN_ENV);
    const c4 = refSha(repoDir);
    await sv("", { range: await rangeBinding(async (a) => gitIn(repoDir, a), `${c3}^..${c4}`) });
    await sv(diffOf(c3), { verdict: "rejected" });
    await sv(diffOf(c4));
    expect(await u()).toEqual([{ sha: c1, header: "feat: add" }]);
    expect(await pushReviewedBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" })).toEqual({
      pushed: false,
      uncovered: [{ sha: c1, header: "feat: add" }],
    });
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");

    await sv("", { range: await rangeBinding(async (a) => gitIn(repoDir, a), `${c1}^..${c2}`) });
    expect(await u()).toEqual([]);
    expect(await pushReviewedBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" })).toEqual({
      pushed: true,
      uncovered: [],
    });
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(c4);
  });
});

describe("pushBranch", () => {
  it("refuses to push when the branch adds personal data or a credential, naming file, line and kind without echoing the value", async () => {
    setupFeatureRepo();
    const privacyFile = join(root, "privacy.yml");
    const markerValue = "MARKER_PRIVATE_DATUM";
    writeFileSync(privacyFile, `personal:\n  - "${markerValue}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", privacyFile);
    commitIn(repoDir, "feat: private leak", { "leak.js": `const a = 1;\nconst b = "${markerValue}";\n` });
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("leak.js");
    expect(err.message).toContain("2");
    expect(err.message).toMatch(/denylist/i);
    expect(err.message).not.toContain(markerValue);
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
    gitIn(repoDir, ["reset", "--hard", "origin/main"]);
    const credValue = ["npm", "a".repeat(36)].join("_");
    commitIn(repoDir, "feat: cred leak", { "cred.js": `const x = 1;\nconst y = 2;\nconst z = "${credValue}";\n` });
    const credErr = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(credErr).toBeInstanceOf(Error);
    expect(credErr.message).toContain("cred.js");
    expect(credErr.message).toContain("3");
    expect(credErr.message).toMatch(/npm-token/i);
    expect(credErr.message).not.toContain(credValue);
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
  });
  it("tells how to rename or declare in guards.output.non_secret_assignments when a credential shape blocks push", async () => {
    setupFeatureRepo();
    const [varName, shapeVal] = [["cache", "Key"].join(""), ["MARKER", "NONSECRET", "123456"].join("_")];
    commitIn(repoDir, "feat: cred shape", { "shape.js": `const ${varName} = "${shapeVal}";\n` });
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("shape.js:1");
    expect(err.message).toMatch(/hardcoded-key-assignment/i);
    expect(err.message).toContain("guards.output.non_secret_assignments");
    expect(err.message).toMatch(/not a secret.*rename|rename.*not a secret/i);
    expect(err.message).not.toContain(shapeVal);
  });
  it("does not suggest guards.output.non_secret_assignments when personal data from the denylist blocks push", async () => {
    setupFeatureRepo();
    const privacyFile = join(root, "privacy.yml");
    const personalVal = "MARKER_DENYLIST_VAL";
    writeFileSync(privacyFile, `personal:\n  - "${personalVal}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", privacyFile);
    commitIn(repoDir, "feat: denylist", { "personal.js": `const p = "${personalVal}";\n` });
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/denylist/i);
    expect(err.message).not.toContain("non_secret_assignments");
    expect(err.message).not.toContain(personalVal);
  });
  it("warns and pushes when flagged values (denylist and credential shape) are only in commits origin already holds", async () => {
    setupFeatureRepo();
    const [m0, pf, personalVal, credVal, rf] = [
      refSha(repoDir, "main"),
      join(root, "p.yml"),
      "MARKER_ALREADY_PUSHED",
      ["npm", "a".repeat(36)].join("_"),
      "refs/heads/feat/demo",
    ];
    writeFileSync(pf, `personal:\n  - "${personalVal}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    const leak = commitIn(repoDir, "feat: old personal", { "l.js": `const a = 1;\nconst v = "${personalVal}";\n` });
    const cred = commitIn(repoDir, "feat: old cred", { "c.js": `const x = 1;\nconst y = 2;\nconst z = "${credVal}";\n` });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    const clean = commitIn(repoDir, "feat: clean", { "ok.js": "export const ok = 1;\n" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    expect(refSha(originDir, rf)).toBe(clean);
    expect(gitIn(repoDir, ["rev-parse", "--abbrev-ref", "@{u}"]).trim()).toBe("origin/feat/demo");
    const warned = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(warned).toContain(leak.slice(0, 7));
    expect(warned).toMatch(/(?:l\.js.{0,20}\b2\b|\bline\s*2\b.{0,20}l\.js)/i);
    expect(warned).toMatch(/denylist/i);
    expect(warned).toContain(cred.slice(0, 7));
    expect(warned).toMatch(/(?:c\.js.{0,20}\b3\b|\bline\s*3\b.{0,20}c\.js)/i);
    expect(warned).toMatch(/npm-token/i);
    expect(warned).not.toContain(personalVal);
    expect(warned).not.toContain(credVal);
    gitIn(originDir, ["update-ref", rf, m0]);
    const e2 = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(e2).toBeInstanceOf(Error);
    expect(e2.message).toContain("l.js");
    expect(e2.message).not.toContain(personalVal);
    expect(refSha(originDir, rf)).toBe(m0);
  });
  it("refuses when a new commit also holds a flagged value, naming only the new commit and leaving origin unchanged", async () => {
    setupFeatureRepo();
    const [pf, oldPersonal, newPersonal, credVal, rf] = [
      join(root, "p.yml"),
      "MARKER_OLD_PERSONAL",
      "MARKER_NEW_PERSONAL",
      ["npm", "a".repeat(36)].join("_"),
      "refs/heads/feat/demo",
    ];
    writeFileSync(pf, `personal:\n  - "${oldPersonal}"\n  - "${newPersonal}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    const leak = commitIn(repoDir, "feat: old personal", { "old-leak.js": `const v = "${oldPersonal}";\n` });
    const cred = commitIn(repoDir, "feat: old cred", { "old-cred.js": `const z = "${credVal}";\n` });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    const newLeak = commitIn(repoDir, "feat: new leak", { "new-leak.js": `const a = 1;\nconst b = "${newPersonal}";\n` });
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain(newLeak.slice(0, 7));
    expect(err.message).toMatch(/(?:new-leak\.js.{0,20}\b2\b|\bline\s*2\b.{0,20}new-leak\.js)/i);
    expect(err.message).toMatch(/denylist/i);
    expect(err.message).not.toContain(leak.slice(0, 7));
    expect(err.message).not.toContain(cred.slice(0, 7));
    expect(err.message).not.toContain("old-leak.js");
    expect(err.message).not.toContain("old-cred.js");
    expect(err.message).not.toContain(oldPersonal);
    expect(err.message).not.toContain(credVal);
    expect(err.message).not.toContain(newPersonal);
    expect(refSha(originDir, rf)).toBe(cred);
  });
  it("refuses when origin's branch is deleted after kj read it, leaving no such branch on origin", async () => {
    setupFeatureRepo();
    const [pf, marker] = [join(root, "p.yml"), "MARKER_MID_DELETE"];
    writeFileSync(pf, `personal:\n  - "${marker}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    commitIn(repoDir, "feat: old leak", { "leak.js": `const v = "${marker}";\n` });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    commitIn(repoDir, "feat: clean", { "ok.js": "export const ok = 1;\n" });
    installHook(repoDir, "pre-push", `unset GIT_DIR\ngit -C "${originDir}" update-ref -d refs/heads/feat/demo`);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
  });
  it("refuses when origin's branch moves back to an older commit meanwhile, leaving origin at that commit", async () => {
    setupFeatureRepo();
    const [m0, pf, marker, rf] = [refSha(repoDir, "main"), join(root, "p.yml"), "MARKER_MID_REWIND", "refs/heads/feat/demo"];
    writeFileSync(pf, `personal:\n  - "${marker}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    commitIn(repoDir, "feat: old leak", { "leak.js": `const v = "${marker}";\n` });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    commitIn(repoDir, "feat: clean", { "ok.js": "export const ok = 1;\n" });
    installHook(repoDir, "pre-push", `unset GIT_DIR\ngit -C "${originDir}" update-ref "${rf}" "${m0}"`);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(refSha(originDir, rf)).toBe(m0);
  });
  it("blocks findings as today when origin's branch names a commit that is not an ancestor of the tip (present or missing locally)", async () => {
    setupFeatureRepo();
    const [pf, marker, rf] = [join(root, "p.yml"), "MARKER_NOT_ANCESTOR", "refs/heads/feat/demo"];
    writeFileSync(pf, `personal:\n  - "${marker}"\n`);
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    const divergedLocal = commitIn(repoDir, "feat: diverged", { "other.js": "export const o = 1;\n" });
    gitIn(repoDir, ["push", "-q", "-u", "origin", "feat/demo"]);
    gitIn(repoDir, ["reset", "--hard", "origin/main"]);
    commitIn(repoDir, "feat: leak", { "leak.js": `const a = 1;\nconst v = "${marker}";\n` });
    const errLocal = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(errLocal).toBeInstanceOf(Error);
    expect(errLocal.message).toContain("leak.js");
    expect(errLocal.message).toMatch(/denylist/i);
    expect(errLocal.message).not.toContain(marker);
    expect(refSha(originDir, rf)).toBe(divergedLocal);

    gitIn(otherDir, ["fetch", "-q", "origin"]);
    gitIn(otherDir, ["checkout", "-qb", "feat/demo2", "origin/main"]);
    const remoteOnly = commitIn(otherDir, "feat: remote only", { "r.js": "export const r = 1;\n" });
    gitIn(otherDir, ["push", "-q", "origin", "feat/demo2"]);
    gitIn(repoDir, ["checkout", "-qb", "feat/demo2", "origin/main"]);
    commitIn(repoDir, "feat: leak2", { "leak2.js": `const b = 1;\nconst w = "${marker}";\n` });
    const errMissing = await pushBranch({ projectDir: repoDir, branch: "feat/demo2", base: "main" }).catch((e) => e);
    expect(errMissing).toBeInstanceOf(Error);
    expect(errMissing.message).toContain("leak2.js");
    expect(errMissing.message).toMatch(/denylist/i);
    expect(errMissing.message).not.toContain(marker);
    expect(refSha(originDir, "refs/heads/feat/demo2")).toBe(remoteOnly);
  });
  it("uses --force-with-lease only when letting a published finding through, never on clean pushes, and never --force or -f alone", async () => {
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const fakeBin = join(root, "fake-bin");
    const pushLog = join(root, "git-push.log");
    mkdirSync(fakeBin);
    writeFileSync(pushLog, "");
    writeFileSync(
      join(fakeBin, "git"),
      `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "push" ]; then\n    printf '%s\\n' "$@" >> "$KJ_TEST_GIT_PUSH_LOG"\n    printf -- '---\\n' >> "$KJ_TEST_GIT_PUSH_LOG"\n    break\n  fi\ndone\nexec "$KJ_TEST_REAL_GIT" "$@"\n`,
    );
    chmodSync(join(fakeBin, "git"), 0o755);
    const readPushes = () => readFileSync(pushLog, "utf8").split("\n---\n").map((s) => s.split("\n").filter(Boolean)).filter((a) => a.length > 0);

    setupFeatureRepo();
    vi.stubEnv("KJ_TEST_REAL_GIT", realGit);
    vi.stubEnv("KJ_TEST_GIT_PUSH_LOG", pushLog);
    vi.stubEnv("PATH", `${fakeBin}${delimiter}${process.env.PATH}`);

    const c1 = commitIn(repoDir, "feat: clean one", { "a.js": "export const a = 1;\n" });
    writeFileSync(pushLog, "");
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    const [args1] = readPushes();
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(c1);
    expect(args1.some((a) => a.startsWith("--force-with-lease"))).toBe(false);
    expect(args1.some((a) => a === "--force" || a === "-f")).toBe(false);

    const c2 = commitIn(repoDir, "feat: clean two", { "b.js": "export const b = 2;\n" });
    writeFileSync(pushLog, "");
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    const [args2] = readPushes();
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(c2);
    expect(args2.some((a) => a.startsWith("--force-with-lease"))).toBe(false);
    expect(args2.some((a) => a === "--force" || a === "-f")).toBe(false);

    const pf = join(root, "p.yml");
    writeFileSync(pf, 'personal:\n  - "MARKER_LEASE_CHECK"\n');
    vi.stubEnv("KJ_PRIVACY_CONFIG", pf);
    const leak = commitIn(repoDir, "feat: published leak", { "leak.js": 'const x = "MARKER_LEASE_CHECK";\n' });
    gitIn(repoDir, ["push", "-q", "origin", "feat/demo"]);
    const c3 = commitIn(repoDir, "feat: clean three", { "c.js": "export const c = 3;\n" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    writeFileSync(pushLog, "");
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    const [args3] = readPushes();
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(c3);
    expect(args3.some((a, i) => a === `--force-with-lease=refs/heads/feat/demo:${leak}` || (a === "--force-with-lease" && args3[i + 1] === `refs/heads/feat/demo:${leak}`))).toBe(true);
    expect(args3.some((a) => a === "--force" || a === "-f")).toBe(false);
  });
  it("pushes with -u origin <branch> and hooks enabled when clean", async () => {
    setupFeatureRepo();
    const head = commitIn(repoDir, "feat: clean", { "clean.js": "export const ok = true;\n" });
    const hookLog = join(root, "pre-push.log");
    installHook(repoDir, "pre-push", `echo MARKER_PRE_PUSH >> "${hookLog}"`);
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(head);
    expect(gitIn(repoDir, ["rev-parse", "--abbrev-ref", "@{u}"]).trim()).toBe("origin/feat/demo");
    expect(readFileSync(hookLog, "utf8")).toContain("MARKER_PRE_PUSH");
  });
  it("never passes --force or --no-verify and throws with git's output when push fails", async () => {
    setupFeatureRepo();
    commitIn(repoDir, "feat: local", { "a.js": "export const a = 1;\n" });
    gitIn(otherDir, ["fetch", "-q", "origin"]);
    gitIn(otherDir, ["checkout", "-qb", "feat/demo", "origin/main"]);
    const remoteTip = commitIn(otherDir, "feat: remote", { "b.js": "export const b = 2;\n" });
    gitIn(otherDir, ["push", "-q", "origin", "feat/demo"]);
    const nonFf = await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" }).catch((e) => e);
    expect(nonFf).toBeInstanceOf(Error);
    expect(nonFf.message).toMatch(/rejected|non-fast-forward|fetch first/i);
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(remoteTip);
    gitIn(repoDir, ["checkout", "-qb", "feat/demo2"]);
    installHook(repoDir, "pre-push", 'echo "MARKER_HOOK_REJECTED" >&2; exit 1');
    const hookErr = await pushBranch({ projectDir: repoDir, branch: "feat/demo2", base: "main" }).catch((e) => e);
    expect(hookErr).toBeInstanceOf(Error);
    expect(hookErr.message).toContain("MARKER_HOOK_REJECTED");
  });
  it("does not push annotated tags even when push.followTags is true", async () => {
    setupFeatureRepo();
    const head = commitIn(repoDir, "feat: tagged", { "tagged.js": "export const t = 1;\n" });
    gitIn(repoDir, ["config", "push.followTags", "true"]);
    gitIn(repoDir, ["tag", "-a", "v1.0.0-marker", "-m", "MARKER_TAG_MESSAGE", head], HUMAN_ENV);
    await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(head);
    expect(gitIn(originDir, ["for-each-ref", "refs/tags"]).trim()).toBe("");
  });
  it.each([["on-demand", true], ["only", true], ["check", false]])("handles push.recurseSubmodules=%s without pushing unpushed submodule commits", async (mode, shouldPush) => {
    setupFeatureRepo();
    const subOrigin = join(root, "sub.git");
    gitIn(root, ["clone", "--bare", "-q", originDir, subOrigin]);
    const subRefs = gitIn(subOrigin, ["show-ref"]);
    gitIn(repoDir, ["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", subOrigin, "sub"]);
    commitIn(join(repoDir, "sub"), "feat: sub", { "sub.js": "export const sub = 1;\n" });
    gitIn(repoDir, ["commit", "-qam", "feat: add sub"], HUMAN_ENV);
    gitIn(repoDir, ["config", "push.recurseSubmodules", mode]);
    if (shouldPush) {
      await pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" });
      expect(refSha(originDir, "refs/heads/feat/demo")).toBe(refSha(repoDir));
    } else {
      await expect(pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" })).rejects.toThrow();
      expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
    }
    expect(gitIn(subOrigin, ["show-ref"])).toBe(subRefs);
  });
});

describe("pushReviewedBranch", () => {
  it("pins the checked SHA across uncoveredCommits, pushBranch, and origin", async () => {
    setupFeatureRepo();
    const c1 = commitIn(repoDir, "feat: one", { "a.js": "export const a = 1;\n" });
    expect(await pushReviewedBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" })).toEqual({ pushed: false, uncovered: [{ sha: c1, header: "feat: one" }] });
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
    await saveVerdict(repoDir, diffOf(c1), { verdict: "approved", reviewer: "codex" });
    commitIn(repoDir, "feat: two", { "b.js": "export const b = 2;\n" });
    expect(await uncoveredCommits({ projectDir: repoDir, base: "main", tip: c1 })).toEqual([]);
    await expect(pushBranch({ projectDir: repoDir, branch: "feat/demo", base: "main", tip: c1 })).rejects.toThrow(/moved/i);
    expect(gitIn(originDir, ["branch", "--list", "feat/demo"]).trim()).toBe("");
    gitIn(repoDir, ["reset", "--hard", c1]);
    expect(await pushReviewedBranch({ projectDir: repoDir, branch: "feat/demo", base: "main" })).toEqual({ pushed: true, uncovered: [] });
    expect(refSha(originDir, "refs/heads/feat/demo")).toBe(c1);
  });
});
