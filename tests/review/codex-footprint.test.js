// HU-5197: the Codex GitHub App's own comment, read beside the kj review by verify-pr.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { footprintLine, judgeFootprint, readFootprint } from "../../src/review/codex-footprint.js";
import { MARKER } from "../../src/review/publish-pr.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { diffHash } from "../../src/review/verdict-store.js";

const HEAD = "b".repeat(40);
const OLD = "d".repeat(40);
const BOT = { __typename: "Bot", login: "chatgpt-codex-connector" };
const HUMAN = { __typename: "User", login: "mallory" };
const body = (review, version = "v1") => `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:${version} ${JSON.stringify({ code_review: { commit_sha: HEAD, has_any_findings: true, has_unresolved_findings: false, status: "completed", ...review }, security_review: { status: null } })} -->\n\n<details>`;
const comment = (review = {}, extra = {}) => ({ author: BOT, editor: BOT, body: body(review), ...extra });
const stateOf = (...comments) => judgeFootprint(comments, HEAD).state;

describe("judgeFootprint", () => {
  it.each([
    ["reviewed", {}], ["findings", { has_unresolved_findings: true }], ["findings", { has_unresolved_findings: true, status: "in_progress" }],
    ["other-commit", { commit_sha: OLD, has_unresolved_findings: true }], ["in-progress", { status: "in_progress" }], ["in-progress", { commit_sha: OLD, status: "queued" }],
    ["unreadable", { status: null }], ["unreadable", { status: "failed" }], ["unreadable", { commit_sha: "bbb" }], ["unreadable", { commit_sha: [OLD] }], ["unreadable", { has_unresolved_findings: null }], ["unreadable", { has_unresolved_findings: "false" }],
  ])("%s: %j", (state, review) => expect(stateOf(comment(review))).toBe(state));

  it.each([
    ["another version", body({}, "v2")], ["malformed JSON", body().replace('{"code', '{code')], ["no state", "<!-- codex-pull-request-review-summary -->\nhello"],
    ["two states", `${body()}\n${body()}`], ["JSON null", body().replace(/\{.*\}/, "null")],
  ])("unreadable: %s", (_, text) => expect(stateOf(comment({}, { body: text }))).toBe("unreadable"));

  it("absent: nobody but that Bot counts, nor its other comments", () => {
    expect(stateOf()).toBe("absent");
    expect(stateOf(comment({}, { author: { ...BOT, __typename: "User" } }), comment({}, { author: HUMAN }), comment({}, { author: null }), comment({}, { body: "hi" }))).toBe("absent");
  });

  it("the last one counts, and one edited by anybody else does not", () => {
    expect(stateOf(comment({ commit_sha: OLD }), comment({}, { editor: null }))).toBe("reviewed");
    expect(judgeFootprint([comment(), comment({}, { editor: HUMAN })], HEAD)).toEqual({ state: "edited", why: expect.stringContaining("edited by mallory") });
    expect(stateOf(comment({}, { editor: { ...BOT, __typename: "User" } }))).toBe("edited");
  });
});

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-footprint-")); execFileSync("git", ["init", "-q", dir]); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const DIFF = "diff --git a/b.md b/b.md\n+b\n";
const REVIEW = { body: `- \`${HEAD.slice(0, 7)}\` docs: b: approved by codex (diff ${diffHash(DIFF).slice(0, 12)}) · sonar n/a\n${MARKER(HEAD)}`, author_association: "OWNER" };
const PR = { headRefOid: HEAD, commits: [{ oid: HEAD, messageHeadline: "docs: b" }] };
const lines = (rows) => ({ exitCode: 0, stdout: rows.map((r) => JSON.stringify(r)).join("\n") });

/** Each read of the PR comments returns the next page of `reads` (the last repeats); an Error is gh failing. */
function fakeRun({ reads = [[]], reviews = [REVIEW], threads = [], calls = [] } = {}) {
  let read = 0;
  return async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "git" && args.includes("--name-only")) return { exitCode: 0, stdout: "b.md" };
    if (cmd === "git") return { exitCode: 0, stdout: args[2] === "rev-list" ? `${args.at(-1)} p0` : DIFF };
    if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(PR) };
    if (args[1] === "graphql" && !args.join(" ").includes("comments(first: 100")) return lines(threads);
    if (args[1] !== "graphql") return lines(reviews);
    const rows = reads[Math.min(read++, reads.length - 1)];
    return rows instanceof Error ? { exitCode: 1, stderr: rows.message } : lines(rows);
  };
}
const commentReads = (calls) => calls.filter((c) => c.join(" ").includes("comments(first: 100"));
function clock() {
  const sleeps = [];
  return { sleeps, now: () => sleeps.reduce((a, b) => a + b, 0), sleep: async (ms) => { sleeps.push(ms); } };
}

describe("verify-pr and the footprint", () => {
  const verify = (run, c = clock()) => verifyPrReview({ projectDir: dir, pr: 7, run, ...c });
  it("reviewed: said, with every page read and the values passed as variables", async () => {
    const calls = [];
    const r = await verify(fakeRun({ reads: [[comment()]], calls }));
    expect(r).toEqual({ ok: true, commits: 1, problems: [], footprint: { ok: true, sha: HEAD.slice(0, 7) } });
    expect(footprintLine(r.footprint)).toBe("✓ Codex reviewed bbbbbbb on GitHub");
    expect(commentReads(calls)[0]).toEqual(expect.arrayContaining(["--paginate", "owner={owner}", "name={repo}", "number=7"]));
  });
  it("findings on the head do not block by themselves: their open threads do", async () => {
    const reads = [[comment({ has_unresolved_findings: true })]];
    const footprint = { ok: false, sha: HEAD.slice(0, 7), why: "Codex reviewed it and found something: its open threads decide" };
    const c = clock();
    expect(await verify(fakeRun({ reads }), c)).toEqual({ ok: true, commits: 1, problems: [], footprint });
    expect(c.sleeps).toEqual([]);
    const thread = { isResolved: false, isOutdated: false, path: "b.md", line: 1, author: BOT.login };
    expect(await verify(fakeRun({ reads, threads: [thread] }))).toEqual({ ok: false, commits: 1, problems: [expect.stringContaining(`unresolved review thread by ${BOT.login}`)], footprint });
  });
  it("another commit, then in progress: polls until the bot reviews the head", async () => {
    const c = clock();
    const r = await verify(fakeRun({ reads: [[comment({ commit_sha: OLD })], [comment({ status: "in_progress" })], [comment()]] }), c);
    expect(r.footprint.ok).toBe(true);
    expect(c.sleeps).toEqual([30_000, 30_000]);
  });
  it("the bot never answers: passes after five minutes, and says why", async () => {
    const c = clock();
    const r = await verify(fakeRun({ reads: [[comment({ commit_sha: OLD })]] }), c);
    expect(r).toMatchObject({ ok: true, footprint: { ok: false, why: "its last review is of ddddddd" } });
    expect(c.now()).toBe(300_000);
    expect(footprintLine(r.footprint)).toBe("⚠ verdict by kj only, no Codex footprint on GitHub for bbbbbbb (its last review is of ddddddd)");
  });
  it.each([["absent", []], ["edited", [comment({}, { editor: HUMAN })]], ["gh failing", new Error("HTTP 502")], ["gh rows", ["x", null]]])("%s: passes at once, with the notice", async (_, rows) => {
    const c = clock();
    expect(await verify(fakeRun({ reads: [rows] }), c)).toMatchObject({ ok: true, footprint: { ok: false, why: expect.any(String) } });
    expect(c.sleeps).toEqual([]);
  });
  it("a run that throws or prints no JSON is unreadable", async () => {
    for (const run of [async () => { throw new Error("ENOENT"); }, async () => ({ exitCode: 0, stdout: "{" })]) {
      expect(await readFootprint({ projectDir: dir, pr: 7, head: HEAD, run })).toMatchObject({ state: "unreadable" });
    }
  });
  it("without a kj review nothing is asked of the bot", async () => {
    const calls = [];
    expect((await verify(fakeRun({ reviews: [], reads: [[comment()]], calls }))).ok).toBe(false);
    expect(commentReads(calls)).toEqual([]);
  });
});
