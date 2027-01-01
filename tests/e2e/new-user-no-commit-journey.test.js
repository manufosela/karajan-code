import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeJourneyProject } from "./helpers/journey-project.js";
import { makeStep, readNext, sealState } from "./helpers/journey-steps.js";

let p;
let commitLine;
let cardId;
let workDir;
const step = makeStep();
const snapshot = (dir = p.dir, prefix = "") => Object.fromEntries(
  fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => ![".git", "node_modules"].includes(entry.name)).flatMap((entry) => {
    const name = path.join(prefix, entry.name);
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? Object.entries(snapshot(full, name)) : [[name, fs.readFileSync(full, "utf8")]];
  }),
);

beforeAll(async () => {
  p = await makeJourneyProject({ initialCommit: false });
  p.setFixture("review.json", JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_APPROVED" }));
  workDir = p.dir;
}, 300_000);
afterAll(() => p?.cleanup());

describe.sequential("new user journey before the first commit", () => {
  it("1. explains how to commit without changing the unborn project", step(async () => {
    const before = snapshot();
    const status = p.git("status", "--porcelain", "--untracked-files=all");
    expect(p.git("ls-files")).toBe("");
    for (const args of [["init"], ["env", "install"], ["harden"]]) {
      const result = await p.run("kj", args);
      expect(result.status, result.output).toBe(3);
      expect(result.output).toContain("package.json");
      expect(result.output).toContain('git add -A && git commit -m "chore: first commit"');
      expect(result.output).toContain(`kj ${args.join(" ")}`);
      expect(snapshot(), result.output).toEqual(before);
      expect(p.git("status", "--porcelain", "--untracked-files=all"), result.output).toBe(status);
      expect(p.git("ls-files"), result.output).toBe("");
      const head = await p.run("git", ["rev-parse", "--verify", "HEAD"]);
      expect(head.status, head.output).not.toBe(0);
      if (args[0] === "init") commitLine = result.output.split("\n").map((line) => line.trim()).find((line) => line === 'git add -A && git commit -m "chore: first commit"');
    }
    expect(commitLine).toBeTruthy();
  }), 300_000);

  it("2. runs the printed first commit command", step(async () => {
    const result = await p.shell(commitLine);
    expect(result.status, result.output).toBe(0);
    expect(p.git("rev-list", "--count", "HEAD").trim()).toBe("1");
  }), 300_000);

  it("3. sets up the project with only pending seal files uncommitted", step(async () => {
    p.git("checkout", "-q", "-b", "chore/setup");
    const init = await p.run("kj", ["init"]);
    expect(init.status, init.output).toBe(0);
    if (/kj identity set/i.test(init.output)) {
      const identity = await p.run("kj", ["identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local"]);
      expect(identity.status, identity.output).toBe(0);
    }
    const env = await p.run("kj", ["env", "install"]);
    expect(env.status, env.output).toBe(0);
    const harden = await p.run("kj", ["harden"]);
    expect(harden.status, harden.output).toBe(0);
    const gate = await p.run("kj", ["review", "--install-gate"]);
    expect(gate.status, gate.output).toBe(0);
    const output = [init, env, harden, gate].map((r) => r.output).join("\n");
    const { dirty, sealed, named } = sealState(p, output);
    expect(dirty.length, output).toBeGreaterThan(0);
    expect(dirty.toSorted(), output).toEqual(sealed.toSorted());
    expect(named, output).toBe(true);
  }), 300_000);

  it("4. creates a card and names its test step in the lane", step(async () => {
    p.git("checkout", "-q", "main");
    p.git("merge", "-q", "--ff-only", "chore/setup");
    const added = await p.run("kj", ["hu", "add", "Add two numbers", "--ac", "add(1, 2) returns 3", "--tests", "add adds two numbers", "--tier", "trivial", "--tier-reason", "single function", "--task-type", "sw", "--json"]);
    expect(added.status, added.output).toBe(0);
    cardId = JSON.parse(added.stdout).short_id;
    expect(cardId).toMatch(/^HU-/);
    const branch = await p.run("kj", ["next", "--card", cardId], workDir);
    expect(branch.status, branch.output).toBe(0);
    const start = /(kj hu start \S+)/.exec(branch.output);
    expect(start, branch.output).toBeTruthy();
    const started = await p.shell(start[1], workDir);
    expect(started.status, started.output).toBe(0);
    const lane = /^\s*cd\s+(.+)$/m.exec(started.output);
    expect(lane, started.output).toBeTruthy();
    workDir = lane[1].trim();
    const next = await readNext(p, cardId, workDir);
    expect(next.next, next.output).toBe(`kj test --card ${cardId}`);
  }), 300_000);
});
