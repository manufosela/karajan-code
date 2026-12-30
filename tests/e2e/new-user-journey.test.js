// Lives in the default suite so every PR's CI and release-npm.yml's Full suite run it before
// publishing, blocking a release harder than the scenario battery when a new user's path breaks.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pendingSeal } from "../../src/harden/pending-seal.js";
import { makeJourneyProject, parseNext } from "./helpers/journey-project.js";

let p;
let workDir;
let cardId;
let aborted = false;
const next = async () => {
  const r = await p.run("kj", ["next", "--card", cardId], workDir);
  if (r.status !== 0) throw new Error(`kj next failed (${r.status}):\n${r.output}`);
  return { ...r, ...parseNext(r.output) };
};
const step = (fn) => async (ctx) => {
  if (aborted) return ctx.skip();
  try { return await fn(ctx); } catch (err) { aborted = true; throw err; }
};

beforeAll(async () => {
  const prevLinearKey = process.env.LINEAR_API_KEY;
  process.env.LINEAR_API_KEY = randomUUID();
  try {
    p = await makeJourneyProject();
  } finally {
    if (prevLinearKey === undefined) delete process.env.LINEAR_API_KEY;
    else process.env.LINEAR_API_KEY = prevLinearKey;
  }
  p.setFixture("add.test.js", 'import { expect, it } from "vitest";\nimport { add } from "../src/add.js";\nit("adds", () => expect(add(1, 2)).toBe(3));\n');
  p.setFixture("add.js", "export const add = (a, b) => a + b;\n");
  p.setFixture("review.json", JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_APPROVED" }));
  workDir = p.dir;
}, 300_000);
afterAll(() => p?.cleanup());

describe.sequential("new user journey from empty folder to first commit", () => {
  it("1. sets up the project on a work branch leaving only pending-seal files uncommitted", step(async () => {
    p.git("checkout", "-q", "-b", "chore/setup");
    const curl = await p.shell("command -v curl");
    expect(curl.stdout.trim()).toBe(path.join(p.root, "bin", "curl"));
    expect(fs.lstatSync(curl.stdout.trim()).isSymbolicLink()).toBe(false);
    const offline = await p.run("curl", ["https://example.invalid/"]);
    expect(offline.status).toBe(6);
    expect(offline.output).toContain("Could not resolve host");
    expect(p.calls().filter((call) => call.name === "curl").at(-1)?.argv).toEqual(["https://example.invalid/"]);
    const init = await p.run("kj", ["init"]);
    expect(init.status, init.output).toBe(0);
    expect(p.calls().filter((call) => call.name === "curl").length, init.output).toBeGreaterThan(1);
    expect(init.output).toMatch(/RTK install (?:failed|command succeeded but rtk binary not found)/i);
    if (/kj identity set/i.test(init.output)) {
      const id = await p.run("kj", ["identity", "set", "--gh", "scenario-user", "--email", "scenario@test.local"]);
      expect(id.status, id.output).toBe(0);
    }
    const envInstall = await p.run("kj", ["env", "install"]);
    expect(envInstall.status, envInstall.output).toBe(0);
    expect(envInstall.output).not.toMatch(/linear/i);
    expect(fs.readFileSync(path.join(p.dir, "AGENTS.md"), "utf8")).toContain("HU Board");
    const harden = await p.run("kj", ["harden"]);
    expect(harden.status, harden.output).toBe(0);
    const gate = await p.run("kj", ["review", "--install-gate"]);
    expect(gate.status, gate.output).toBe(0);
    const dirty = p.git("status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3));
    const sealed = pendingSeal(p.dir);
    const setupOutput = `${init.output}\n${envInstall.output}\n${harden.output}\n${gate.output}`;
    expect(dirty.length).toBeGreaterThan(0);
    expect(dirty.toSorted(), setupOutput).toEqual(sealed.toSorted());
    expect(dirty.every((f) => {
      const folder = path.posix.dirname(f);
      return setupOutput.includes(f) || (folder !== "." && setupOutput.includes(folder));
    }), setupOutput).toBe(true);
    expect(dirty.every((f) => f.startsWith(".karajan/hooks/") || f.startsWith(".github/workflows/kj-"))).toBe(true);
  }), 300_000);

  it("2. creates a card, opens its branch as kj tells, and kj next names the test step", step(async () => {
    p.git("checkout", "-q", "main");
    p.git("merge", "-q", "--ff-only", "chore/setup");
    const added = await p.run("kj", ["hu", "add", "Add two numbers", "--ac", "add(1, 2) returns 3", "--tests", "add adds two numbers", "--tier", "trivial", "--tier-reason", "single function", "--task-type", "sw", "--json"]);
    expect(added.status, added.output).toBe(0);
    cardId = JSON.parse(added.stdout).short_id;
    expect(cardId).toMatch(/^HU-/);
    p.setFixture("commit-msg.json", JSON.stringify({ header: `feat(add): add function (${cardId})`, body: "" }));

    const branchCheck = await p.run("kj", ["next", "--card", cardId], workDir);
    expect(branchCheck.status, branchCheck.output).toBe(0);
    const startMatch = /(kj hu start \S+)/.exec(branchCheck.output);
    expect(startMatch, branchCheck.output).toBeTruthy();
    const started = await p.shell(startMatch[1], workDir);
    expect(started.status, started.output).toBe(0);
    const laneMatch = /^\s*cd\s+(.+)$/m.exec(started.output);
    expect(laneMatch, started.output).toBeTruthy();
    workDir = laneMatch[1].trim();

    const n = await next();
    expect(n.next, n.output).toMatch(new RegExp(`^kj test --card ${cardId}$`));
    const res = await p.shell(n.next, workDir);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toMatch(/fail before kj code/i);
  }), 300_000);

  it("3. after the red test, kj next names the code step and runs it", step(async () => {
    const n = await next();
    expect(n.next, n.output).toMatch(new RegExp(`^kj code --card ${cardId}\\b`));
    const res = await p.shell(n.next, workDir);
    expect(res.status, res.output).toBe(0);
    expect(fs.existsSync(path.join(workDir, "src", "add.js"))).toBe(true);
    const vitest = await p.run("npx", ["vitest", "run", "tests/add.test.js"], workDir);
    expect(vitest.status, vitest.output).toBe(0);
  }), 300_000);

  it("4. kj next names the review step", step(async () => {
    const n = await next();
    expect(n.next, n.output).toBe("kj review --staged");
  }), 300_000);

  it("5. staging work before review causes git commit to be refused without moving HEAD", step(async () => {
    const n = await next();
    if (n.first) expect((await p.shell(n.first, workDir)).status).toBe(0);
    else p.gitIn(workDir, "add", "src/add.js", "tests/add.test.js");
    const before = p.gitIn(workDir, "rev-parse", "HEAD").trim();
    const commit = await p.run("git", ["commit", "-m", `feat: premature (${cardId})`], workDir);
    expect(commit.status, commit.output).not.toBe(0);
    expect(commit.output).toContain("kj review --staged");
    expect(p.gitIn(workDir, "rev-parse", "HEAD").trim()).toBe(before);
  }), 300_000);

  it("6. runs kj review --staged named by kj next with codex approving", step(async () => {
    const scansBefore = p.state.scans;
    const callsBefore = p.calls().length;
    const n = await next();
    expect(n.next, n.output).toBe("kj review --staged");
    const rev = await p.shell(n.next, workDir);
    expect(rev.status, rev.output).toBe(0);
    const reviewCalls = p.calls().slice(callsBefore);
    expect(p.state.scans, rev.output).toBeGreaterThan(scansBefore);
    expect(reviewCalls.some((c) => c.name === "codex"), rev.output).toBe(true);
    expect(reviewCalls.some((c) => c.name === "claude"), rev.output).toBe(false);
  }), 300_000);

  it("7. runs kj commit named by kj next and leaves nothing of the card in git status", step(async () => {
    const n = await next();
    expect(n.next, n.output).toBe(`kj commit --card ${cardId}`);
    const beforeCount = Number(p.gitIn(workDir, "rev-list", "--count", "HEAD").trim());
    const committed = await p.shell(n.next, workDir);
    expect(committed.status, committed.output).toBe(0);
    const afterCount = Number(p.gitIn(workDir, "rev-list", "--count", "HEAD").trim());
    expect(afterCount).toBe(beforeCount + 1);
    expect(p.gitIn(workDir, "log", "-1", "--format=%B")).toContain(cardId);
    const committedFiles = p.gitIn(workDir, "show", "--format=", "--name-only", "HEAD").trim().split("\n");
    expect(committedFiles).toEqual(expect.arrayContaining(["src/add.js", "tests/add.test.js"]));
    expect(p.gitIn(workDir, "status", "--porcelain", "--untracked-files=all").trim()).toBe("");
  }), 300_000);

  it("8. kj next names the pull request", step(async () => {
    const n = await next();
    expect(n.next, n.output).toBe(`kj pr --card ${cardId}`);
  }), 300_000);
});
