// HU-5749 (ADR 0083): a merge is measured against git's automatic merge of its parents.
import { expect, it } from "vitest";

import { remergedTree } from "../../src/review/range-commits.js";

const TREE = "a".repeat(40);
const MERGE_TREE = ["merge-tree", "--write-tree", "--allow-unrelated-histories", "m1^1", "m1^2"];
const run = (exitCode, first) => async (args) => (expect(args).toEqual(MERGE_TREE), { exitCode, stdout: `${first}\n100644 b 1\tx.js\n`, stderr: "fatal: x" });
it.each([0, 1])("takes the tree git's merge of the first two parents leaves, unrelated histories too (exit %i)", async (exitCode) => {
  expect(await remergedTree(run(exitCode, TREE), "m1")).toBe(TREE);
});
it.each([[128, TREE], [1, ""]])("fails loudly when git gives no tree (exit %i, first line %j)", async (exitCode, first) => {
  await expect(remergedTree(run(exitCode, first), "m1")).rejects.toThrow("git merge-tree of m1 gave no tree: fatal: x");
});

// HU-5759: an octopus is folded, each step merging the next parent into a commit of the merge so far.
const octopus = (commitExit, calls) => async (args) => {
  calls.push(args);
  if (!args.includes("commit-tree")) return { exitCode: 0, stdout: `${String(calls.length).repeat(40)}\n` };
  return { exitCode: commitExit, stdout: "c0ffee\n", stderr: "fatal: y" };
};
it("folds the third parent into the merge of the first two, over a commit that has both as parents", async () => {
  const calls = [];
  expect(await remergedTree(octopus(0, calls), "m1", ["p3"])).toBe("3".repeat(40));
  expect(calls[1].slice(calls[1].indexOf("commit-tree"), -2)).toEqual(["commit-tree", "1".repeat(40), "-p", "m1^1", "-p", "m1^2"]);
  expect(calls[2].slice(-2)).toEqual(["c0ffee", "p3"]);
});
it("fails loudly when git cannot commit the merge so far", async () => {
  await expect(remergedTree(octopus(128, []), "m1", ["p3"])).rejects.toThrow("git commit-tree for m1 failed: fatal: y");
});
