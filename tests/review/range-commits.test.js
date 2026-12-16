// HU-5749 (ADR 0083): the commits a reviewed range spans, the unit the line budget binds.
import { describe, expect, it } from "vitest";

import { commitsRange, rangeCommits } from "../../src/review/range-commits.js";

describe("range commits", () => {
  it.each([["a..b", "a..b"], ["a...b", "a..b"], ["a..", "a..HEAD"], ["...b", "HEAD..b"], ["origin/main", "origin/main..HEAD"], ["c^..c", "c^..c"]])("%s walks %s", (range, walked) => {
    expect(commitsRange(range)).toBe(walked);
  });

  it("walks commits oldest first keeping merges, with short sha, parent (empty tree for root) and merge flag", async () => {
    const calls = [];
    const git = async (args) => {
      calls.push(args);
      return args[0] === "hash-object" ? "e0e0e0\n" : "commit r00t\nr00t r0 \ncommit c1c1\nc1c1 c1 r00t\ncommit m1m1\nm1m1 m1 c1c1 s2s2\n";
    };
    const commits = await rangeCommits(git, "x...y");
    expect(commits).toHaveLength(3);
    expect(commits).toMatchObject([
      { sha: "r00t", short: "r0", parent: "e0e0e0", merge: false },
      { sha: "c1c1", short: "c1", parent: "r00t", merge: false },
      { sha: "m1m1", short: "m1", merge: true },
    ]);
    expect(calls[0]).not.toContain("--no-merges");
    expect(calls[0]).toEqual(["rev-list", "--reverse", "--format=%H %h %P", "x..y"]);
  });
});
