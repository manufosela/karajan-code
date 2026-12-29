import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenCommand } from "../../src/commands/harden.js";

let repo;
let prevNoReview;
const logger = { info: () => {}, warn: () => {}, error: () => {} };
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const runHarden = async () => {
  const events = [];
  const res = await hardenCommand({
    projectDir: repo, profile: "standard", ci: false, guidelines: false, logger,
    onWritten: () => events.push("written"),
    contractReview: async () => { events.push("review"); return { verdict: "approved", reviewer: "fake", issues: [] }; },
  });
  return { res, events };
};

beforeEach(() => {
  prevNoReview = process.env.KJ_NO_CONTRACT_REVIEW;
  delete process.env.KJ_NO_CONTRACT_REVIEW;
  repo = mkdtempSync(join(tmpdir(), "kj-harden-on-written-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  git("config", "user.email", "t@t");
  git("config", "user.name", "T");
  writeFileSync(join(repo, "README.md"), "hi\n");
  git("add", "README.md");
  git("commit", "-qm", "chore: first");
});

afterEach(() => {
  if (prevNoReview === undefined) delete process.env.KJ_NO_CONTRACT_REVIEW;
  else process.env.KJ_NO_CONTRACT_REVIEW = prevNoReview;
  rmSync(repo, { recursive: true, force: true });
});

describe("hardenCommand onWritten", () => {
  it("calls onWritten once before contractReview on a reviewed branch", async () => {
    git("checkout", "-qb", "chore/kj");
    const { res, events } = await runHarden();
    expect(res.ok).toBe(true);
    expect(events).toEqual(["written", "review"]);
  });

  it("calls onWritten once when no contract review runs", async () => {
    const { res, events } = await runHarden();
    expect(res.ok).toBe(true);
    expect(events).toEqual(["written"]);
  });
});
