import { describe, expect, it } from "vitest";
import { commit, git, reviewer, run, useBaseMergeRepo, dir } from "./_base-merge-repo.js";

import { settleHistory } from "../../src/review/history-check.js";
import { laterChanges } from "../../src/review/later-changes.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const USES_HELPER = 'import { markerHelper } from "./helper.js";\nmarkerHelper();\n';
const finding = { id: "R-1", severity: "high", category: "correctness", file: "src/use.js", line: 1, description: "markerHelper is not exported by helper.js" };
const verdict = () => ({ approved: false, blocking_issues: [finding], non_blocking_suggestions: [] });

/** A first branch commit that uses what only the base has, a clean merge that brings it, and a commit on top. */
function fixBroughtByTheBase() {
  const from = commit({ "src/helper.js": "export const other = 1;\n" }, "prepare");
  git("checkout", "-qb", "feature");
  commit({ "src/use.js": USES_HELPER }, "use the helper");
  git("checkout", "-q", "main");
  const base = commit({ "src/helper.js": "export const other = 1;\nexport const markerHelper = () => {};\n", "src/upstream.js": "const MARKER_UPSTREAM = 1;\n" }, "base");
  git("update-ref", "refs/remotes/origin/main", base);
  git("checkout", "-q", "feature");
  git("merge", "--no-ff", "-qm", "merge base", "main");
  const tip = commit({ "CHANGELOG.md": "MARKER_TOP\n" }, "on top");
  return `${from}..${tip}`;
}

describe("HU-6379: a fix the base brings reaches the history check", () => {
  useBaseMergeRepo();

  it("lifts a finding fixed in another file by a clean merge of the base, without what else the base brings", async () => {
    const range = fixBroughtByTheBase();
    seedRagLedger(dir, ["src/use.js", "CHANGELOG.md"]);
    await run(range);
    const { rendered, task, history } = reviewer.mock.calls[0][0];
    expect(`${rendered}\n${task}`).not.toContain("+export const markerHelper");
    const prompts = [];
    const ask = async (prompt) => {
      prompts.push(prompt);
      const state = prompt.includes("+export const markerHelper") ? "gone" : "present";
      return { ok: true, output: JSON.stringify({ checks: [{ index: 0, state, reason: "checked" }] }) };
    };
    const settled = await settleHistory(verdict(), { whole: ["src/use.js", "CHANGELOG.md"], history, ask });
    expect(settled.verdict).toMatchObject({ approved: true, blocking_issues: [] });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("+MARKER_TOP");
    expect(prompts[0]).toContain("src/upstream.js");
    expect(prompts[0]).not.toContain("MARKER_UPSTREAM");
  });

  it("does not present a handwritten guard removed by a later base merge as a fix", async () => {
    const from = commit({ "src/other.js": "MARKER_INITIAL\n" }, "prepare");
    git("checkout", "-qb", "feature");
    commit({ "src/use.js": "MARKER_DEFECT\n" }, "introduce defect");
    commit({ "src/other.js": "MARKER_INITIAL\nMARKER_GUARD\n" }, "add guard");
    git("checkout", "-q", "main");
    const base = commit({ "src/other.js": "MARKER_INITIAL\nMARKER_BASE_CHANGE\n" }, "base change");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    commit({ "src/other.js": "MARKER_INITIAL\nMARKER_BASE_CHANGE\nMARKER_OTHER_HAND\n" }, "resolve without guard");
    const tip = git("rev-parse", "HEAD").trim();
    seedRagLedger(dir, ["src/use.js", "src/other.js"]);
    await run(`${from}..${tip}`);
    const later = await reviewer.mock.calls[0][0].history.later();
    expect(git("show", `${tip}:src/other.js`)).not.toContain("MARKER_GUARD");
    expect(later).toContain("MARKER_OTHER_HAND");
    expect(later).not.toContain("+MARKER_GUARD");
  });

});

const part = (file, ...lines) => [`diff --git a/${file} b/${file}`, "@@ -1 +1 @@", ...lines].join("\n");

describe("laterChanges", () => {
  const own = part("src/use.js", "+import x from './lib/index.js';", " context unrelated");

  it.each([
    ["the commit names", "src/helper.js", "+fix", part("src/use.js", "+import './helper.js';")],
    ["the commit names by its folder", "src/lib/index.js", "+fix", own],
    ["names the commit's file", "src/register.js", "+load('./use.js')", own],
    ["the commit changed too", "src/use.js", "+fix", own],
  ])("shows whole a file of the base that %s", (_, file, line, commitDiff) => {
    const net = part(file, line);
    expect(laterChanges({ own: commitDiff, net, byHand: "" })).toBe(net);
  });

  it("does not show a guard absent from the final net change when the same file has other manual changes", () => {
    const net = part("src/other.js", "-MARKER_INITIAL", "+MARKER_BASE_CHANGE", "+MARKER_OTHER_HAND");
    const byHand = part("src/other.js", "-MARKER_INITIAL", "+MARKER_GUARD", "+MARKER_OTHER_HAND");
    const later = laterChanges({ own, net, byHand });
    expect(later).toContain("+MARKER_OTHER_HAND");
    expect(later).not.toContain("+MARKER_GUARD");
  });

  it("keeps only the manual occurrence of the same edit in separate hunks", () => {
    const net = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -1,3 +1,3 @@", " MARKER_BASE_CONTEXT", "-MARKER_OLD", "+MARKER_NEW", " MARKER_BASE_END", "@@ -20,3 +20,3 @@", " MARKER_HAND_CONTEXT", "-MARKER_OLD", "+MARKER_NEW", " MARKER_HAND_END"].join("\n");
    const byHand = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -20,3 +20,3 @@", " MARKER_HAND_CONTEXT", "-MARKER_OLD", "+MARKER_NEW", " MARKER_HAND_END"].join("\n");
    const later = laterChanges({ own, net, byHand });
    expect(later).not.toContain("MARKER_BASE_CONTEXT");
    expect(later).toContain("@@ -20,3 +20,3 @@\n MARKER_HAND_CONTEXT\n-MARKER_OLD\n+MARKER_NEW");
    expect(later.match(/\+MARKER_NEW/g)).toHaveLength(1);
    expect(later.match(/-MARKER_OLD/g)).toHaveLength(1);
  });

  it("keeps only the manual occurrence when both edits share a hunk", () => {
    const net = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -1,6 +1,6 @@", " function MARKER_BASE() {", "-MARKER_OLD", "+MARKER_NEW", " }", " function MARKER_HAND() {", "-MARKER_OLD", "+MARKER_NEW", " }"].join("\n");
    const byHand = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -1,6 +1,6 @@", " function MARKER_BASE() {", " MARKER_NEW", " }", " function MARKER_HAND() {", "-MARKER_OLD", "+MARKER_NEW", " }"].join("\n");
    const later = laterChanges({ own, net, byHand });
    expect(later).toContain("function MARKER_HAND() {\n-MARKER_OLD\n+MARKER_NEW");
    expect(later).not.toContain("function MARKER_BASE() {\n-MARKER_OLD");
    expect(later.match(/\+MARKER_NEW/g)).toHaveLength(1);
    expect(later.match(/-MARKER_OLD/g)).toHaveLength(1);
  });

  it("preserves line numbers after the base adds lines before a manual edit", () => {
    const header = "diff --git a/src/unrelated.js b/src/unrelated.js";
    const net = [header, "@@ -1,5 +1,7 @@", " MARKER_ONE", "+MARKER_BASE_A", "+MARKER_BASE_B", " MARKER_TWO", " MARKER_THREE", "-MARKER_OLD_HAND", "+MARKER_NEW_HAND", " MARKER_FIVE"].join("\n");
    const brought = [header, "@@ -1,5 +1,7 @@", " MARKER_ONE", "+MARKER_BASE_A", "+MARKER_BASE_B", " MARKER_TWO", " MARKER_THREE", " MARKER_OLD_HAND", " MARKER_FIVE"].join("\n");
    const byHand = [header, "@@ -4,4 +4,4 @@", " MARKER_TWO", " MARKER_THREE", "-MARKER_OLD_HAND", "+MARKER_NEW_HAND", " MARKER_FIVE"].join("\n");
    const later = laterChanges({ own, net, byHand, brought });
    expect(later).toContain("@@ -2,4 +4,4 @@\n MARKER_TWO\n MARKER_THREE\n-MARKER_OLD_HAND\n+MARKER_NEW_HAND\n MARKER_FIVE");
    expect(later).not.toContain("+MARKER_BASE_A");
    expect(later).not.toContain("+MARKER_BASE_B");
  });

  it("preserves line numbers after the base removes a line before a manual edit", () => {
    const header = "diff --git a/src/unrelated.js b/src/unrelated.js";
    const net = [header, "@@ -1,5 +1,4 @@", " MARKER_ONE", "-MARKER_GONE", " MARKER_THREE", "-MARKER_OLD_HAND", "+MARKER_NEW_HAND", " MARKER_FIVE"].join("\n");
    const brought = [header, "@@ -1,5 +1,4 @@", " MARKER_ONE", "-MARKER_GONE", " MARKER_THREE", " MARKER_OLD_HAND", " MARKER_FIVE"].join("\n");
    const byHand = [header, "@@ -2,3 +2,3 @@", " MARKER_THREE", "-MARKER_OLD_HAND", "+MARKER_NEW_HAND", " MARKER_FIVE"].join("\n");
    const later = laterChanges({ own, net, byHand, brought });
    expect(later).toContain("@@ -3,3 +2,3 @@\n MARKER_THREE\n-MARKER_OLD_HAND\n+MARKER_NEW_HAND\n MARKER_FIVE");
    expect(later).not.toContain("-MARKER_GONE");
  });

  it("preserves the position of a manual line in a file added by the base", () => {
    const header = "diff --git a/src/unrelated.js b/src/unrelated.js";
    const net = [header, "@@ -0,0 +1,4 @@", "+MARKER_BASE_1", "+MARKER_BASE_2", "+MARKER_HAND", "+MARKER_BASE_3"].join("\n");
    const brought = [header, "@@ -0,0 +1,3 @@", "+MARKER_BASE_1", "+MARKER_BASE_2", "+MARKER_BASE_3"].join("\n");
    const byHand = [header, "@@ -1,3 +1,4 @@", " MARKER_BASE_1", " MARKER_BASE_2", "+MARKER_HAND", " MARKER_BASE_3"].join("\n");
    const later = laterChanges({ own, net, byHand, brought });
    expect(later).toContain("@@ -0,0 +3,1 @@\n+MARKER_HAND");
    expect(later).not.toContain("+MARKER_BASE_");
  });

  it("keeps only the manual occurrence of a line removed by both changes", () => {
    const net = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -1,3 +1,2 @@", " MARKER_BASE_CONTEXT", "-MARKER_REMOVED", " MARKER_BASE_END", "@@ -20,3 +19,2 @@", " MARKER_HAND_CONTEXT", "-MARKER_REMOVED", " MARKER_HAND_END"].join("\n");
    const byHand = ["diff --git a/src/unrelated.js b/src/unrelated.js", "@@ -19,3 +19,2 @@", " MARKER_HAND_CONTEXT", "-MARKER_REMOVED", " MARKER_HAND_END"].join("\n");
    const later = laterChanges({ own, net, byHand });
    expect(later).not.toContain("MARKER_BASE_CONTEXT");
    expect(later).toContain("@@ -20,3 +19,2 @@\n MARKER_HAND_CONTEXT\n-MARKER_REMOVED");
    expect(later.match(/-MARKER_REMOVED/g)).toHaveLength(1);
  });

  it("only names the other files of the base, and keeps what was changed in them by hand", () => {
    const net = [part("unrelated.js", "+BASE"), part("both.js", "+BASE", "+HAND"), part("hand.js", "+ONLY_HAND")].join("\n");
    const byHand = [part("both.js", "+HAND"), part("hand.js", "+ONLY_HAND")].join("\n");
    const later = laterChanges({ own, net, byHand });
    expect(later).not.toContain("+BASE");
    expect(later).toContain("diff --git a/unrelated.js b/unrelated.js\n(");
    expect(later).toContain("+HAND");
    expect(later).toContain(part("hand.js", "+ONLY_HAND"));
    expect(later.match(/left out here/g)).toHaveLength(2);
  });
});
