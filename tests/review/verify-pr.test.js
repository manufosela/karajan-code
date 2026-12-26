// KJC-TSK-1088: CI checks that every commit of a PR carries its cross-AI verdict,
// as published by kj review --publish-pr: one review for the PR's head, from a
// member of the repo, listing each commit with the hash of the diff it brought.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { MARKER, publishPrReview } from "../../src/review/publish-pr.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { diffHash, saveVerdict } from "../../src/review/verdict-store.js";
import { runCommand } from "../../src/utils/process.js";
import { typeChangeCommit } from "./_type-change.js";

let dir;
// A real repo, so git check-attr (linguist-generated) answers instead of failing.
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-verify-")); execFileSync("git", ["init", "-q", dir]); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const DIFFS = { aaa1111: "diff --git a/a.js b/a.js\n+const a = 1;\n", bbb2222: "diff --git a/b.js b/b.js\n+const b = 2;\n" };
const PR = { headRefOid: "bbb2222", commits: [{ oid: "aaa1111", messageHeadline: "feat: a" }, { oid: "bbb2222", messageHeadline: "fix: b" }] };
// HU-4046: a verdict whose Sonar pre-gate analysed x.js, the file every fake commit touches by default.
const SONAR = { ran: true, covered: ["x.js"] };

// KJC-BUG-0391: merges, as {sha: {parents, tree, merged}}; merged is what git merge-tree gives.
// KJC-BUG-0438: blobs, as {"rev:file": id}; a file not listed has the same blob at every revision.
function fakeGit(args, diffs, merges, names = {}, blobs = {}) {
  const sub = args[2];
  if (args.includes("--name-only")) return { exitCode: 0, stdout: (names[args.at(-1)] ?? ["x.js"]).join("\n") };
  if (sub === "rev-parse" && args.includes("--verify")) return { exitCode: 0, stdout: blobs[args.at(-1)] ?? `blob-${args.at(-1).split(":")[1]}` };
  if (sub === "rev-list") return { exitCode: 0, stdout: [args.at(-1), ...(merges[args.at(-1)]?.parents ?? ["p0"])].join(" ") };
  if (sub === "rev-parse") return { exitCode: 0, stdout: merges[args.at(-1).replace("^{tree}", "")]?.tree ?? "" };
  if (sub === "merge-tree") return Object.values(merges).find((m) => m.parents.join() === args.slice(-2).join())?.merged ?? { exitCode: 1, stdout: "" };
  return { exitCode: 0, stdout: diffs[args.at(-1)] ?? "" };
}

// HU-4270: permissions, as {login: permission}; a login not listed fails the lookup (HTTP 404).
function fakeRun({ reviews = [], posted = [], diffs = DIFFS, pr = PR, merges = {}, names = {}, blobs = {}, permissions = {}, asked = [] } = {}) {
  return async (cmd, args) => {
    if (cmd === "gh" && args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
    const login = /\/collaborators\/(.+)\/permission$/.exec(String(args[1]))?.[1];
    if (cmd === "gh" && login) { asked.push(login); return login in permissions ? { exitCode: 0, stdout: `${permissions[login]}\n` } : { exitCode: 1, stderr: "HTTP 404: Not Found" }; }
    if (cmd === "git") return fakeGit(args, diffs, merges, names, blobs);
    if (cmd === "gh" && args.includes("POST")) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
    if (cmd === "gh" && args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
    if (cmd === "gh" && args[0] === "api") return { exitCode: 0, stdout: "[]" };
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
}

/** The review body kj review --publish-pr posts for PR, so both sides read the same format. */
async function publishedBody() {
  for (const diff of Object.values(DIFFS)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR, summary: "ok (diff deadbeef0000) inside" });
  const posted = [];
  await publishPrReview({ projectDir: dir, pr: 7, run: fakeRun({ posted }) });
  return posted[0].find((a) => a.startsWith("body=")).slice("body=".length);
}

describe("verifyPrReview", () => {
  it("passes when a member's kj review for the head lists every commit with its diff hash", async () => {
    const body = await publishedBody();
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "OWNER" }] }) });
    expect(r).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });

  // HU-4046: --no-verify skips the commit gate's Sonar check, so CI reads the proof on the published line.
  it("a code commit listed without its Sonar mark fails; a docs-only one passes without it", async () => {
    const body = (await publishedBody()).replaceAll(" · sonar ok", "");
    const reviews = [{ body, author_association: "OWNER" }];
    const code = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews, names: { bbb2222: ["README.md"] } }) });
    expect(code.problems).toEqual(["aaa1111 (feat: a): its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr"]);
    const docs = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews, names: { aaa1111: ["README.md"], bbb2222: ["docs/x.md"] } }) });
    expect(docs).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });

  it("a commit that only changes a source's type (git T) is code: listed as sonar n/a, it fails", async () => {
    const { oid, diff } = typeChangeCommit(dir);
    const body = `- \`${oid.slice(0, 7)}\` feat: x: approved by codex (diff ${diffHash(diff).slice(0, 12)}) · sonar n/a\n${MARKER(oid)}`;
    const gh = fakeRun({ reviews: [{ body, author_association: "OWNER" }], pr: { headRefOid: oid, commits: [{ oid, messageHeadline: "feat: x" }] } });
    const run = (cmd, args, opts) => (cmd === "git" ? runCommand(cmd, args, opts) : gh(cmd, args, opts));
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run });
    expect(r.problems).toEqual([expect.stringMatching(/\(feat: x\): its verdict carries no Sonar proof/)]);
  });

  it("fails naming the commit whose diff no longer matches the published hash", async () => {
    const body = await publishedBody();
    const diffs = { ...DIFFS, aaa1111: "diff --git a/a.js b/a.js\n+const a = 9;\n" };
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "MEMBER" }], diffs }) });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.stringMatching(/aaa1111 \(feat: a\)/)]);
  });

  // KJC-BUG-0386 (#2283): git abbreviates the index lines by the clone's object count.
  it("passes when this clone abbreviates the index lines to another length than the publisher's", async () => {
    const as = (len) => Object.fromEntries(Object.entries(DIFFS).map(([sha, d]) => [sha, `index ${"0".repeat(len)}..${"a".repeat(len)}\n${d}`]));
    const seenByPublisher = as(9);
    for (const diff of Object.values(seenByPublisher)) await saveVerdict(dir, diff, { verdict: "approved", reviewer: "codex", sonar: SONAR });
    const posted = [];
    await publishPrReview({ projectDir: dir, pr: 7, run: fakeRun({ posted, diffs: seenByPublisher }) });
    const body = posted[0].find((a) => a.startsWith("body=")).slice("body=".length);
    const ci = fakeRun({ reviews: [{ body, author_association: "OWNER" }], diffs: as(7) });
    const run = async (cmd, args, opts) => (cmd === "git" && args.includes("--abbrev=9") ? { exitCode: 0, stdout: seenByPublisher[args.at(-1)] } : ci(cmd, args, opts));
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run })).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });

  it("fails when no kj review was published on the PR", async () => {
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [] }) });
    expect(r).toMatchObject({ ok: false, problems: [expect.stringMatching(/no kj review published by a member/)] });
  });

  // KJC-BUG-0391: "Update branch" puts a merge of main on top. A clean merge brings no work of
  // the PR, so it needs no verdict, and the review published for the earlier head still proves
  // every commit (the diff hashes do); a merge that resolved conflicts by hand still needs one.
  const MERGED = { ...PR, headRefOid: "mmm3333", commits: [...PR.commits, { oid: "mmm3333", messageHeadline: "Merge branch 'main'" }] };
  it("passes over a clean merge of main with the review published for the earlier head", async () => {
    const body = await publishedBody();
    const merges = { mmm3333: { parents: ["bbb2222", "main000"], tree: "t1", merged: { exitCode: 0, stdout: "t1\n" } } };
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "OWNER" }], pr: MERGED, merges }) });
    expect(r).toEqual({ ok: true, commits: 3, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });

  it("still asks a verdict of a merge whose tree is not the clean merge of its parents", async () => {
    const body = await publishedBody();
    const merges = { mmm3333: { parents: ["bbb2222", "main000"], tree: "t2", merged: { exitCode: 0, stdout: "t1\n" } } };
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "OWNER" }], pr: MERGED, merges }) });
    expect(r.problems).toEqual([expect.stringMatching(/mmm3333/)]);
  });

  it("ignores a kj review written by someone who is not a member of the repo", async () => {
    const body = await publishedBody();
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "CONTRIBUTOR" }] }) });
    expect(r.ok).toBe(false);
  });

  // HU-4270 (KJC-BUG-0586, #4198): the CI token cannot see a private org membership, so a member reads as CONTRIBUTOR.
  describe("a review whose association is not trusted", () => {
    const by = (body, login, author_association = "CONTRIBUTOR") => ({ body, author_association, user: { login } });
    it("counts when its author has write permission on the repository", async () => {
      const body = await publishedBody();
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [by(body, "jorge")], permissions: { jorge: "write" } }) });
      expect(r).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
    });

    it("does not count with read permission, naming the login, the association and the permission", async () => {
      const body = await publishedBody();
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [by(body, "jorge")], permissions: { jorge: "read" } }) });
      expect(r.ok).toBe(false);
      expect(r.problems).toContain("review by jorge not counted: association CONTRIBUTOR and repository permission read; if jorge is an org member, their membership may be private: make it public (orgs/<org>/public_members) or give them write access");
    });

    it("does not count when the permission lookup fails, and names it", async () => {
      const body = await publishedBody();
      const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [by(body, "jorge", "FIRST_TIME_CONTRIBUTOR")] }) });
      expect(r.ok).toBe(false);
      expect(r.problems).toContain("review by jorge not counted: association FIRST_TIME_CONTRIBUTOR and permission lookup failed: HTTP 404: Not Found");
    });

    it("asks the permission once per login, however many reviews it wrote", async () => {
      const body = await publishedBody();
      const asked = [];
      const reviews = [by(body, "jorge"), by(body, "jorge", "NONE"), by(body, "ana"), by("loose comment", "eve")];
      await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews, permissions: { jorge: "read", ana: "maintain" }, asked }) });
      expect(asked).toEqual(["jorge", "ana"]);
    });
  });

  it("fails naming a commit the review does not list", async () => {
    const body = (await publishedBody()).split("\n").filter((l) => !l.includes("aaa1111")).join("\n");
    const r = await verifyPrReview({ projectDir: dir, pr: 7, run: fakeRun({ reviews: [{ body, author_association: "COLLABORATOR" }] }) });
    expect(r.problems).toEqual([expect.stringMatching(/aaa1111/)]);
  });

  // KJC-BUG-0388: kj harden --commit is the human's act, signed from the phone; no AI reviews it.
  describe("the seal commit", () => {
    const HOOK = [".karajan", "hooks", "pre-commit"].join("/");
    const PROV = ".karajan/supervisor-provenance.json";
    const unlisted = async () => (await publishedBody()).split("\n").filter((l) => !l.includes("aaa1111")).join("\n");
    const verify = async (names, sealed, blobs = {}) => verifyPrReview({ projectDir: dir, pr: 7, sealed, run: fakeRun({ reviews: [{ body: await unlisted(), author_association: "OWNER" }], names, blobs }) });
    const signedSeal = { files: new Set([HOOK]), complete: true, signed: true };

    it("needs no verdict when it only touches files the roster-signed seal vouches for, and is named", async () => {
      const r = await verify({ aaa1111: [HOOK, PROV] }, signedSeal);
      expect(r).toMatchObject({ ok: true, problems: [], sealCommits: ["aaa1111"] });
    });

    it("a PR that only brings the seal needs no published review; anything else without one is told to publish it", async () => {
      const pr = { headRefOid: "aaa1111", commits: [{ oid: "aaa1111", messageHeadline: "chore(harden): sealed" }] };
      const seal = await verifyPrReview({ projectDir: dir, pr: 7, sealed: signedSeal, run: fakeRun({ pr, names: { aaa1111: [HOOK, PROV] } }) });
      expect(seal).toMatchObject({ ok: true, sealCommits: ["aaa1111"] });
      const code = await verifyPrReview({ projectDir: dir, pr: 7, sealed: signedSeal, run: fakeRun({ names: { aaa1111: [HOOK, PROV] } }) });
      expect(code).toMatchObject({ ok: false, problems: [expect.stringMatching(/no kj review published/)] });
      // KJC-BUG-0438: a PR of clean merges only, with no review, is not a seal PR.
      const merges = { mmm3333: { parents: ["bbb2222", "main000"], tree: "t1", merged: { exitCode: 0, stdout: "t1\n" } } };
      const mergeOnly = { headRefOid: "mmm3333", commits: [{ oid: "mmm3333", messageHeadline: "Merge main" }] };
      const merged = await verifyPrReview({ projectDir: dir, pr: 7, sealed: signedSeal, run: fakeRun({ pr: mergeOnly, merges }) });
      expect(merged).toMatchObject({ ok: false, problems: [expect.stringMatching(/no kj review published/)] });
    });

    // HU-5500 (#5500): the seal PR is the seal commit plus the merge of main on top.
    it("the seal plus a clean merge of main needs no published review; with an unreviewed commit it still does", async () => {
      const merges = { mmm3333: { parents: ["aaa1111", "main000"], tree: "t1", merged: { exitCode: 0, stdout: "t1\n" } } };
      const seal = { oid: "aaa1111", messageHeadline: "chore(harden): sealed" };
      const merge = { oid: "mmm3333", messageHeadline: "Merge main" };
      const check = (commits) => verifyPrReview({ projectDir: dir, pr: 7, sealed: signedSeal, run: fakeRun({ pr: { headRefOid: "mmm3333", commits }, merges, names: { aaa1111: [HOOK, PROV] } }) });
      expect(await check([seal, merge])).toEqual({ ok: true, commits: 2, problems: [], sealCommits: ["aaa1111"] });
      const code = await check([seal, merge, { oid: "bbb2222", messageHeadline: "fix: b" }]);
      expect(code).toMatchObject({ ok: false, problems: [expect.stringMatching(/no kj review published/)] });
    });

    it("still needs one when the seal is unsigned, incomplete, or the commit touches anything else", async () => {
      for (const [names, sealed] of [
        // HU-4654: no roster (unsigned) and a hook the seal's verification did not re-render.
        [{ aaa1111: [HOOK, PROV] }, { ...signedSeal, signed: false, files: new Set() }],
        [{ aaa1111: [HOOK, PROV] }, { ...signedSeal, complete: false }],
        [{ aaa1111: [HOOK, "src/a.js"] }, signedSeal],
        [{ aaa1111: [] }, signedSeal],
        // KJC-BUG-0438: a hook-only commit before the seal signs those bytes is not the seal act.
        [{ aaa1111: [HOOK] }, signedSeal],
      ]) {
        expect((await verify(names, sealed)).problems, JSON.stringify(names)).toEqual([expect.stringMatching(/aaa1111/)]);
      }
    });

    // KJC-BUG-0438: a hooks-plus-provenance precursor that a later valid seal replaced.
    it("still needs one when a later commit replaced what this one left", async () => {
      for (const file of [PROV, HOOK]) {
        const blobs = { [`aaa1111:${file}`]: "forged", [`HEAD:${file}`]: "signed" };
        const r = await verify({ aaa1111: [HOOK, PROV] }, signedSeal, blobs);
        expect(r.problems, file).toEqual([expect.stringMatching(/aaa1111/)]);
      }
    });
  });

  const rr = () => {
    const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...a], { encoding: "utf8" });
    const ci = (m, f, b, rm) => { if (rm) git("rm", "-q", rm); if (f) { fs.writeFileSync(path.join(dir, f), b); git("add", f); } git("commit", "-qm", m); return git("rev-parse", "HEAD").trim(); };
    const h = (a, b) => diffHash(git("diff", a, b)).slice(0, 12);
    const check = (lines, head, xs) => {
      const gh = fakeRun({ reviews: [{ body: [...lines, MARKER(head)].join("\n"), author_association: "OWNER" }], pr: { headRefOid: head, commits: xs.map(([oid, messageHeadline]) => ({ oid, messageHeadline })) } });
      return verifyPrReview({ projectDir: dir, pr: 7, run: (c, a, o) => (c === "git" ? runCommand(c, a, o) : gh(c, a, o)) });
    };
    const ln = (c, m, hash, sn = "ok") => `- \`${c.slice(0, 7)}\` ${m}: approved by codex (diff ${hash}) · sonar ${sn}`;
    ci("0", "README.md", "0\n");
    return { git, ci, h, check, ln };
  };
  it("range approval and invalid spans", async () => {
    const { git, ci, h, check, ln } = rr();
    const main = git("rev-parse", "--abbrev-ref", "HEAD").trim();
    git("checkout", "-qb", "s"); const side = ci("s", "s.js", "s=1\n"); git("checkout", "-q", main);
    const [c0, c1, c2] = [ci("0", "a.js", "a=1\n"), ci("a", "b.js", "b=1\n"), ci("b", "b.js", "b=2\n")];
    const [l0, l2] = [ln(c0, "0", h(`${c0}^`, c0)), ln(c2, "b", h(`${c2}^`, c2))];
    const sp = (to, hash) => `- \`${c1.slice(0, 7)}\` a: approved by codex together with the commits up to \`${to}\` (diff ${hash}) · sonar ok`;
    const xs = [[c0, "0"], [c1, "a"], [c2, "b"]];
    const bad = `${c1.slice(0, 7)} (a): no approved verdict for the diff it brings`;
    expect(await check([l0, sp(c2.slice(0, 7), h(`${c1}^`, c2)), l2], c2, xs)).toEqual({ ok: true, commits: 3, problems: [], footprint: expect.objectContaining({ ok: false }) });
    expect(await check([l0, sp(c2.slice(0, 7), h(`${c1}^`, c2)), l2], c2, [[c0, "0"], [c2, "b"], [c1, "a"]])).toEqual({ ok: true, commits: 3, problems: [], footprint: expect.objectContaining({ ok: false }) });
    expect((await check([l0, sp(c0.slice(0, 7), h(`${c1}^`, c0)), l2], c2, xs)).problems).toEqual([bad]);
    expect((await check([l0, sp("deadbef", h(`${c1}^`, c2)), l2], c2, xs)).problems).toEqual([bad]);
    expect((await check([sp(side.slice(0, 7), h(`${c1}^`, side)), ln(side, "s", h(`${side}^`, side)), l2], c2, [[c1, "a"], [side, "s"], [c2, "b"]])).problems).toEqual([bad]);
    expect((await check([l0, sp(c2.slice(0, 7), h(`${c1}^`, c1)), l2], c2, xs)).problems).toEqual([bad]);
  });
  it("needs no Sonar on deleted source", async () => {
    const { ci, h, check, ln } = rr();
    const [a, b] = [ci("t", "t.js", "t=1\n"), ci("d", "README.md", "d\n", "t.js")];
    const r = await check([`- \`${a.slice(0, 7)}\` t: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${h(`${a}^`, b)}) · sonar n/a`, ln(b, "d", h(`${b}^`, b), "n/a")], b, [[a, "t"], [b, "d"]]);
    expect(r).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });
  it("a new line for a replaced end is tried although an older line of that commit carries its Sonar proof", async () => {
    const { git, ci, h, ln } = rr();
    const [a, x] = [ci("a", "a.js", "a=1\n"), ci("x", "b.js", "b=1\n")];
    const oldReview = {
      body: [`- \`${a.slice(0, 7)}\` a: approved by codex together with the commits up to \`${x.slice(0, 7)}\` (diff ${h(`${a}^`, x)}) · sonar ok`, ln(x, "x", h(`${x}^`, x)), MARKER(x)].join("\n"),
      author_association: "OWNER",
    };
    fs.writeFileSync(path.join(dir, "b.js"), "b=2\n");
    git("add", "b.js");
    git("commit", "--amend", "-qm", "x2");
    const x2 = git("rev-parse", "HEAD").trim();
    const review = (sonarA) => ({
      body: [`- \`${a.slice(0, 7)}\` a: approved by codex together with the commits up to \`${x2.slice(0, 7)}\` (diff ${h(`${a}^`, x2)}) · sonar ${sonarA}`, ln(x2, "x2", h(`${x2}^`, x2)), MARKER(x2)].join("\n"),
      author_association: "OWNER",
    });
    const runWith = (reviews) => {
      const gh = fakeRun({ reviews, pr: { headRefOid: x2, commits: [{ oid: a, messageHeadline: "a" }, { oid: x2, messageHeadline: "x2" }] } });
      return verifyPrReview({ projectDir: dir, pr: 7, run: (c, args, opts) => (c === "git" ? runCommand(c, args, opts) : gh(c, args, opts)) });
    };
    expect(await runWith([oldReview, review("ok")])).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
    expect(await runWith([oldReview, review("n/a")])).toMatchObject({
      ok: false,
      problems: [`${a.slice(0, 7)} (a): its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr`],
    });
  });

  it("passes an empty-net-diff range A^..B with sonar n/a when B removes A's source file", async () => {
    const { ci, h, check, ln } = rr();
    const [a, b] = [ci("feat a", "a.js", "a=1\n"), ci("undo a", "", "", "a.js")];
    const lineA = `- \`${a.slice(0, 7)}\` feat a: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${h(`${a}^`, b)}) · sonar n/a`;
    const r = await check([lineA, ln(b, "undo a", h(`${b}^`, b), "n/a")], b, [[a, "feat a"], [b, "undo a"]]);
    expect(r).toEqual({ ok: true, commits: 2, problems: [], footprint: expect.objectContaining({ ok: false }) });
  });

  it("asks Sonar proof when A brings two source files and only one is gone at the head", async () => {
    const { git, ci, h, check, ln } = rr();
    fs.writeFileSync(path.join(dir, "keep.js"), "k=1\n");
    fs.writeFileSync(path.join(dir, "gone.js"), "g=1\n");
    git("add", "keep.js", "gone.js");
    git("commit", "-qm", "feat both");
    const a = git("rev-parse", "HEAD").trim();
    const b = ci("rm gone", "", "", "gone.js");
    const lineA = `- \`${a.slice(0, 7)}\` feat both: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${h(`${a}^`, b)}) · sonar n/a`;
    const r = await check([lineA, ln(b, "rm gone", h(`${b}^`, b), "n/a")], b, [[a, "feat both"], [b, "rm gone"]]);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([`${a.slice(0, 7)} (feat both): its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr`]);
  });

  it("asks Sonar proof when a source file is removed and added again so it exists at the head", async () => {
    const { ci, h, check, ln } = rr();
    const a = ci("feat a", "a.js", "a=1\n");
    const b = ci("rm a", "", "", "a.js");
    const c = ci("readd a", "a.js", "a=2\n");
    const lineA = `- \`${a.slice(0, 7)}\` feat a: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${h(`${a}^`, b)}) · sonar n/a`;
    const r = await check([lineA, ln(b, "rm a", h(`${b}^`, b), "n/a"), ln(c, "readd a", h(`${c}^`, c), "ok")], c, [[a, "feat a"], [b, "rm a"], [c, "readd a"]]);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([`${a.slice(0, 7)} (feat a): its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr`]);
  });

  it("asks Sonar proof when a source file is renamed and listed without Sonar proof", async () => {
    const { git, h, check, ln, ci } = rr();
    const a = ci("feat old", "old.js", "x=1\n");
    git("mv", "old.js", "new.js");
    git("commit", "-qm", "rename");
    const b = git("rev-parse", "HEAD").trim();
    const lineA = `- \`${a.slice(0, 7)}\` feat old: approved by codex together with the commits up to \`${b.slice(0, 7)}\` (diff ${h(`${a}^`, b)}) · sonar n/a`;
    const r = await check([lineA, ln(b, "rename", h(`${b}^`, b), "ok")], b, [[a, "feat old"], [b, "rename"]]);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([`${a.slice(0, 7)} (feat old): its verdict carries no Sonar proof: run kj review --staged with Sonar up, then kj review --publish-pr`]);
  });
});
