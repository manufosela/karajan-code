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
