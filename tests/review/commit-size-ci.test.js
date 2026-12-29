import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...args) => reviewMock(...args) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/card-first.js", async (orig) => ({ ...(await orig()), checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { reviewRefusal } from "../../src/review/card-step.js";
import { cardState } from "../../src/hu/card-flow.js";
import { nextCommand } from "../../src/commands/next.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { discardOf } from "../../src/harden/sentinel/sentinel-discard.mjs";
import { shellSegments } from "../../src/harden/sentinel/sentinel-shell.mjs";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const lines = (n) => `${Array.from({ length: n }, (_, i) => `MARKER_LINE_${i}`).join("\n")}\n`;
const workflow = (run, { top = "", job = "", step = "", trigger = "pull_request" } = {}) =>
  `name: budget\non: ${trigger}\n${top}jobs:\n  budget:\n    runs-on: ubuntu-latest\n${job}    steps:\n      - name: budget\n${step}        run: ${run}\n`;

describe("review staged CI commit size (HU-6256)", () => {
  let dir;
  const cwd = process.cwd();
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const put = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  const stage = (files = { "src/app.js": 250 }) => {
    for (const [file, count] of Object.entries(files)) put(file, lines(count));
    git("add", "--", ...Object.keys(files));
    seedRagLedger(dir, Object.keys(files));
  };
  const ci = (body, rel = ".github/workflows/shrink-budget.yml") => put(rel, body);
  const run = async (flags = { staged: true }, method_gates = {}) => {
    process.exitCode = 0;
    reviewMock.mockClear();
    const output = [];
    const log = (...args) => output.push(args.join(" "));
    const spies = [vi.spyOn(console, "log").mockImplementation(log), vi.spyOn(console, "warn").mockImplementation(log), vi.spyOn(process.stderr, "write").mockImplementation((s) => (output.push(String(s)), true))];
    try {
      const result = await reviewGateCommand({ config: { projectDir: dir, method_gates }, flags, logger: { info: log, warn: log, error: log } });
      return { result, out: output.join("\n"), exit: process.exitCode };
    } finally { spies.forEach((spy) => spy.mockRestore()); }
  };
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-size-ci-")));
    git("init", "-q", "-b", "main");
    git("config", "user.name", "tester");
    git("config", "user.email", "tester@example.com");
    put("seed.txt", "base\n");
    git("add", "seed.txt");
    git("commit", "-qm", "base");
    process.chdir(dir);
    reviewMock.mockReset().mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
  });
  afterEach(() => {
    process.chdir(cwd);
    process.exitCode = 0;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["job environment", { job: '    env:\n      LOC_LIMIT: "200"\n' }],
    ["project default", {}],
  ])("blocks before review using %s and reports both budgets and largest files", async (_name, opts) => {
    ci(workflow("node kj.js pr-size", opts));
    stage({ "src/largest.js": 150, "src/second.js": 70, "src/third.js": 30, "src/fourth.js": 1, "tests/app.test.js": 12 });
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    expect(reviewMock).not.toHaveBeenCalled();
    for (const value of ["251", "12", "200", "400", "largest.js", "150", "second.js", "70", "third.js", "30", "shrink-budget.yml"]) expect(result.out).toContain(value);
    expect(result.out.match(/biggest files:[^\n;]*/)?.[0] ?? "").not.toContain("fourth.js");
  });

  it.each([
    ["higher code limit", 300, 250, 1, {}, "approved"],
    ["lower code limit", 100, 150, 1, {}, "rejected"],
    ["zero workflow code limit", 0, 10, 1, {}, "rejected"],
    ["project test limit", 200, 10, 80, { commit_test_size_max: 50 }, "rejected"],
  ])("uses the workflow or project limit: %s", async (_name, limit, code, tests, gates, verdict) => {
    ci(workflow("node kj.js pr-size", { job: `    env:\n      LOC_LIMIT: "${limit}"\n` }));
    stage({ "src/app.js": code, "tests/app.test.js": tests });
    const result = await run({ staged: true }, gates);
    expect(result.result.verdict).toBe(verdict);
    expect(reviewMock).toHaveBeenCalledTimes(verdict === "approved" ? 1 : 0);
    expect(result.exit).toBe(verdict === "approved" ? 0 : 1);
  });

  it("disables the explicit block when the project code limit is zero and there is no workflow", async () => {
    stage({ "src/app.js": 10, "tests/app.test.js": 1 });
    const result = await run({ staged: true }, { commit_size: "block", commit_size_max: 0 });
    expect(result).toMatchObject({ exit: 0, result: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no workflow", null],
    ["another name", workflow("node kj.js pr-size"), ".github/workflows/budget.yml"],
    ["known name without pr-size", workflow("echo hello")],
    ["invalid YAML", "jobs: [broken\n"],
  ])("warns and reviews when CI does not block: %s", async (name, body, file) => {
    if (body) ci(body, file);
    stage();
    const result = await run();
    expect(result).toMatchObject({ exit: 0, result: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(result.out).toMatch(/250[\s\S]*200[\s\S]*partition the commit/i);
    if (name === "invalid YAML") expect(result.out.match(/(invalid|parse|yaml)/gi)?.length).toBe(1);
  });

  it.each([
    ["commit_test_size_max", { commit_test_size_max: 50 }, "method_gates.commit_test_size_max"],
    ["legacy pr_test_size_max", { pr_test_size_max: 50 }, "pr_test_size_max"],
    ["default", {}, "default"],
  ])("names the source of the test limit: %s", async (_name, gates, source) => {
    ci(workflow("node kj.js pr-size"));
    stage({ "src/app.js": 250, "tests/app.test.js": 12 });
    const result = await run({ staged: true }, gates);
    expect(result.result.verdict).toBe("rejected");
    expect(result.out).toContain(source);
    expect(reviewMock).not.toHaveBeenCalled();
  });

  it("honors explicit warn even when a workflow limits commit size", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage();
    const result = await run({ staged: true }, { commit_size: "warn" });
    expect(result).toMatchObject({ exit: 0, result: { verdict: "approved" } });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(result.out).toMatch(/250[\s\S]*200[\s\S]*partition the commit/i);
  });

  it("reports both figures and largest files for explicit block without CI", async () => {
    stage({ "src/app.js": 250, "tests/app.test.js": 12 });
    const result = await run({ staged: true }, { commit_size: "block" });
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected" } });
    expect(reviewMock).not.toHaveBeenCalled();
    for (const value of ["250", "12", "200", "400", "app.js"]) expect(result.out).toContain(value);
  });

  it("escapes control characters in file names in the refusal and issue", async () => {
    const newline = String.fromCharCode(10);
    const escape = String.fromCharCode(27);
    stage({ [`src/MARKER_${newline}${escape}file.js`]: 250 });
    const result = await run({ staged: true }, { commit_size: "block" });
    expect(result.result.reviewer).toBe("pr-size");
    for (const message of [result.out, result.result.issues[0].description]) {
      expect(message).not.toContain(escape);
      expect(message).not.toContain(`MARKER_${newline}`);
      expect(message).toContain("MARKER_");
      expect(message).toContain("file.js");
    }
  });

  it("does not store size refusals or make Solomon due after three attempts", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage();
    const diff = git("diff", "--cached");
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await run());
    expect(results.map((r) => r.result.reviewer)).toEqual(["pr-size", "pr-size", "pr-size"]);
    expect(await loadVerdict(dir, diffHash(diff))).toBeFalsy();
    expect(await reviewRefusal({ projectDir: dir, config: { projectDir: dir }, logger: { warn() {} } })).toBeNull();
  });

  it("refuses --check even when an approved verdict exists", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage();
    await saveVerdict(dir, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", issues: [], sonar: { ran: true, covered: ["src/app.js"], uncovered: [] }, rag: { mode: "pass", covered: ["src/app.js"], uncovered: [] } });
    const result = await run({ check: true });
    expect(result.exit).toBe(1);
    expect(result.out).toMatch(/pr-size|partition the commit/i);
    expect(reviewMock).not.toHaveBeenCalled();
  });

  it("leaves the card state and next action unchanged after a size refusal", async () => {
    await savePlan(dir, { planId: "p-6256", version: 2, hus: [{ id: "hu_6256", short_id: "HU-6256", title: "MARKER_CARD", status: "running", claimed_by: "dev", task_type: "sw", acceptance_criteria: ["MARKER_AC"] }] });
    git("checkout", "-qb", "feat/HU-6256");
    ci(workflow("node kj.js pr-size --limit 200"));
    stage();
    const args = { config: { projectDir: dir }, flags: { card: "HU-6256", base: "main" }, log: () => {}, runGh: async () => { throw new Error("no pull request"); } };
    const before = await cardState({ projectDir: dir, cardId: "HU-6256" });
    const nextBefore = await nextCommand(args);
    const result = await run();
    const after = await cardState({ projectDir: dir, cardId: "HU-6256" });
    const nextAfter = await nextCommand(args);
    expect(result.result.reviewer).toBe("pr-size");
    expect(after).toEqual(before);
    expect(nextAfter).toEqual(nextBefore);
    expect(nextAfter.command ?? "").not.toMatch(/kj code .*--retry/);
  });

  it("reviews an in-budget staged diff", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage({ "src/app.js": 200 });
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(result.out).not.toMatch(/git (?:--literal-pathspecs )?restore --staged|split/i);
  });

  it("does not measure lines brought by a staged merge of the base branch", async () => {
    git("checkout", "-qb", "feature");
    put("feature.txt", "feature\n");
    git("add", "feature.txt");
    git("commit", "-qm", "feature");
    git("checkout", "-q", "main");
    put("src/base.js", lines(500));
    git("add", "src/base.js");
    git("commit", "-qm", "base growth");
    git("checkout", "-q", "feature");
    git("merge", "--no-commit", "--no-ff", "main");
    ci(workflow("node kj.js pr-size --limit 200"));
    seedRagLedger(dir, ["src/base.js"]);
    const result = await run();
    expect(result.result.verdict).toBe("approved");
    expect(result.exit).toBe(0);
    expect(result.out).not.toMatch(/partition the commit/i);
    expect(result.out).not.toMatch(/git (?:--literal-pathspecs )?restore --staged|split/i);
  });

  it("proposes a first commit with paired tests and a shell-quoted git restore command for the rest", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage({
      "src/a.js": 150,
      "src/b.js": 120,
      "tests/a.test.js": 40,
      "tests/b.test.js": 90,
    });
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    expect(reviewMock).not.toHaveBeenCalled();
    const restoreLine = result.out.split("\n").find((l) => l.includes("git restore --staged -- "));
    expect(restoreLine).toBeDefined();
    expect(restoreLine).not.toContain("--literal-pathspecs");
    expect(restoreLine).toMatch(/(['"])src\/b\.js\1/);
    expect(restoreLine).toMatch(/(['"])tests\/b\.test\.js\1/);
    expect(restoreLine).not.toContain("src/a.js");
    expect(restoreLine).not.toContain("tests/a.test.js");
    const nonRestoreOut = result.out.split("\n").filter((l) => !l.includes("git restore --staged -- ")).join("\n");
    expect(nonRestoreOut).toContain("src/a.js");
    expect(nonRestoreOut).toContain("tests/a.test.js");
  });

  it("says an oversized single file has to be split, naming it and its size", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage({ "src/app.js": 250 });
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    expect(reviewMock).not.toHaveBeenCalled();
    expect(result.out).toMatch(/split/i);
    expect(result.out).toMatch(/src\/app\.js[\s\S]*\b250\b|\b250\b[\s\S]*src\/app\.js/);
    expect(result.out).not.toMatch(/git (?:--literal-pathspecs )?restore --staged/);
  });

  it("unstages both paths of a staged rename when it goes in the rest of the split", async () => {
    const tagged = (n, tag) => `${Array.from({ length: n }, (_, i) => `MARKER_${tag}_${i}`).join("\n")}\n`;
    ci(workflow("node kj.js pr-size --limit 200"));
    const oldBody = tagged(200, "OLD");
    const newBody = `${oldBody}${tagged(120, "NEW")}`;
    const aBody = tagged(150, "A");
    put("src/old.js", oldBody);
    git("add", "src/old.js");
    git("commit", "-qm", "old");
    git("mv", "src/old.js", "src/zz-new.js");
    put("src/zz-new.js", newBody);
    put("src/a.js", aBody);
    git("add", "src/zz-new.js", "src/a.js");
    seedRagLedger(dir, ["src/zz-new.js", "src/a.js"]);
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    const restoreLine = result.out.split("\n").find((l) => l.includes("git restore --staged -- "));
    expect(restoreLine).toBeDefined();
    const cmd = restoreLine.slice(restoreLine.indexOf("git restore --staged -- "));
    expect(cmd).toMatch(/(['"])src\/old\.js\1/);
    expect(cmd).toMatch(/(['"])src\/zz-new\.js\1/);
    execFileSync("sh", ["-c", cmd], { cwd: dir, env: isolatedGitEnv(), encoding: "utf8" });
    expect(git("diff", "--cached", "--name-status").trim()).toBe("A\tsrc/a.js");
    expect(fs.readFileSync(path.join(dir, "src/a.js"), "utf8")).toBe(aBody);
    expect(fs.readFileSync(path.join(dir, "src/zz-new.js"), "utf8")).toBe(newBody);
    expect(fs.existsSync(path.join(dir, "src/old.js"))).toBe(false);
  });

  it("uses literal pathspecs so a rest file named :(glob)src/* does not unstage first-commit files", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    const files = { "-lead.js": 110, ":(glob)src/*": 100, "src/a.js": 40, "src/b.js": 40 };
    for (const [file, count] of Object.entries(files)) put(file, lines(count));
    git("--literal-pathspecs", "add", "--", ...Object.keys(files));
    seedRagLedger(dir, Object.keys(files));
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    const restoreLine = result.out.split("\n").find((l) => l.includes("git --literal-pathspecs restore --staged -- "));
    expect(restoreLine).toBeDefined();
    const cmd = restoreLine.slice(restoreLine.indexOf("git --literal-pathspecs restore --staged -- "));
    execFileSync("sh", ["-c", cmd], { cwd: dir, env: isolatedGitEnv(), encoding: "utf8" });
    expect(git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean).toSorted()).toEqual(["-lead.js", "src/a.js", "src/b.js"]);
  });

  it("quotes rest files with newlines and single quotes without raw control characters so bash unstages them", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    const nl = String.fromCharCode(10);
    const files = { "src/a.js": 150, [`src/with${nl}line.js`]: 100, "src/with'quote.js": 100 };
    for (const [file, count] of Object.entries(files)) put(file, lines(count));
    git("--literal-pathspecs", "add", "--", ...Object.keys(files));
    seedRagLedger(dir, Object.keys(files));
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    const restoreLine = result.out.split("\n").find((l) => l.includes("git restore --staged -- "));
    expect(restoreLine).toBeDefined();
    const cmd = restoreLine.slice(restoreLine.indexOf("git restore --staged -- "));
    expect(cmd).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    execFileSync("bash", ["-c", cmd], { cwd: dir, env: isolatedGitEnv(), encoding: "utf8" });
    expect(git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean)).toEqual(["src/a.js"]);
  });

  it("the simple restore command passes kj's discard guard (discardOf answers null)", async () => {
    ci(workflow("node kj.js pr-size --limit 200"));
    stage({ "src/a.js": 150, "src/b.js": 120, "tests/a.test.js": 40, "tests/b.test.js": 90 });
    const result = await run();
    expect(result).toMatchObject({ exit: 1, result: { verdict: "rejected", reviewer: "pr-size" } });
    const restoreLine = result.out.split("\n").find((l) => l.includes("git restore --staged -- "));
    expect(restoreLine).toBeDefined();
    const cmd = restoreLine.slice(restoreLine.indexOf("git restore --staged -- "));
    const segs = shellSegments(cmd);
    expect(segs).toHaveLength(1);
    expect(discardOf(segs[0], dir)).toBeNull();
  });
});
