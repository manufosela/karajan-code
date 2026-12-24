import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deriveCardState } from "../../src/hu/card-flow.js";
import { contractDrift } from "../../src/test/contract.js";
import { stageByName } from "../../src/hu/card-cycle.js";
import { cycleCode, cycleTest } from "../../src/hu/card-cycle-steps.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

let dir;
const OLD = "tests/old.test.js";
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-retired-contract-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("treats a retired test deletion as the tester's work, not code", () => {
  const contract = { red: "verified", files: [], retired: [OLD] };
  expect(deriveCardState({ contract, changedFiles: [OLD] })).toBe("red_checked");
});

it("reports a retired file recreated after recording as contract drift", () => {
  const contract = { files: [], retired: [OLD] };
  expect(contractDrift(dir, contract)).toEqual([]);
  fs.mkdirSync(path.join(dir, "tests")); fs.writeFileSync(path.join(dir, OLD), "MARKER_RECREATED");
  expect(contractDrift(dir, contract)).toEqual([OLD]);
});

it("stages named files when an already-staged retirement is detected as a rename, but rejects a nonexistent name", () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  git("init", "-q"); fs.mkdirSync(path.join(dir, "tests")); fs.writeFileSync(path.join(dir, OLD), "MARKER_OLD");
  git("add", OLD); git("commit", "-qm", "base"); fs.rmSync(path.join(dir, OLD)); git("add", OLD);
  fs.writeFileSync(path.join(dir, "tests/new.test.js"), "MARKER_OLD");
  git("add", "tests/new.test.js");
  expect(git("diff", "--cached", "--name-status")).toContain(`R100\t${OLD}\ttests/new.test.js`);
  stageByName(dir, [OLD, "tests/new.test.js"]);
  expect(git("diff", "--cached", "--name-only")).toContain("tests/new.test.js");
  expect(git("diff", "--cached", "--no-renames", "--name-status")).toContain(`D\t${OLD}`);
  expect(() => stageByName(dir, ["tests/missing.test.js"])).toThrow();
});

it("stages project-relative names when a retirement is already staged in a repository subfolder", () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const project = path.join(dir, "app");
  git("init", "-q"); fs.mkdirSync(path.join(project, "tests"), { recursive: true });
  fs.writeFileSync(path.join(project, OLD), "MARKER_OLD");
  git("add", "app/tests/old.test.js"); git("commit", "-qm", "base");
  fs.rmSync(path.join(project, OLD)); git("add", "app/tests/old.test.js");
  fs.writeFileSync(path.join(project, "tests/new.test.js"), "MARKER_NEW");
  stageByName(project, [OLD, "tests/new.test.js"]);
  expect(git("diff", "--cached", "--name-status")).toContain("D\tapp/tests/old.test.js");
  expect(git("diff", "--cached", "--name-status")).toContain("A\tapp/tests/new.test.js");
});

it("stages the deletion of a modified and staged retired file", () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  git("init", "-q"); fs.mkdirSync(path.join(dir, "tests")); fs.writeFileSync(path.join(dir, OLD), "MARKER_OLD");
  git("add", OLD); git("commit", "-qm", "base");
  fs.writeFileSync(path.join(dir, OLD), "MARKER_CHANGED"); git("add", OLD); fs.rmSync(path.join(dir, OLD));
  expect(git("status", "--porcelain")).toContain(`MD ${OLD}`);
  stageByName(dir, [OLD]);
  expect(git("ls-files", "--", OLD)).toBe("");
});

it.each(["", "app"])("stages other changes when a retirement was committed in project %s", (subfolder) => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const project = path.join(dir, subfolder);
  git("init", "-q"); fs.mkdirSync(path.join(project, "tests"), { recursive: true });
  fs.writeFileSync(path.join(project, OLD), "MARKER_OLD"); git("add", "-A"); git("commit", "-qm", "base");
  fs.rmSync(path.join(project, OLD)); git("add", "-A"); git("commit", "-qm", "retire");
  fs.writeFileSync(path.join(project, "tests/new.test.js"), "MARKER_NEW");
  expect(() => stageByName(project, [OLD, "tests/new.test.js"])).not.toThrow();
  expect(git("diff", "--cached", "--name-only")).toContain(path.posix.join(subfolder, "tests/new.test.js"));
});

it("continues from coder to review when the retirement was committed", async () => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const previousPlans = process.env.KJ_PLANS_DIR; const previousExit = process.exitCode;
  const plans = fs.mkdtempSync(path.join(os.tmpdir(), "kj-retired-plans-")); process.env.KJ_PLANS_DIR = plans;
  try {
    git("init", "-q", "-b", "main"); put(".gitignore", ".karajan/\n"); put(OLD, "MARKER_OLD\n"); put("src/feature.js", "MARKER_BASE\n");
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6029");
    await savePlan(dir, { planId: "p-6029", version: 2, hus: [{ id: "hu_6029", short_id: "HU-6029", title: "MARKER_CARD", status: "running", task_type: "sw", acceptance_criteria: ["Given MARKER_AC"] }] });
    fs.rmSync(path.join(dir, OLD)); git("add", OLD); git("commit", "-qm", "retire");
    const files = [{ path: "tests/new.test.js", sha256: "unused" }]; put("tests/new.test.js", "MARKER_NEW\n");
    put(".karajan/harness/test-contract/HU-6029.json", JSON.stringify({ card: "HU-6029", red: "verified", files, retired: [OLD] }));
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleCode({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } } }, flags: { card: "HU-6029", base: "main" }, deps: { launch }, run: async () => { put("src/feature.js", "MARKER_CHANGED\n"); return { ok: true }; } });
    expect(result.cycle.stop).toBeUndefined();
    const spec = launch.mock.calls[0]?.[0]; expect(typeof spec === "string" ? spec : spec?.command).toBe("kj review --staged --cycle");
    expect(git("diff", "--cached", "--name-only")).toContain("src/feature.js");
  } finally {
    process.exitCode = previousExit; if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(plans, { recursive: true, force: true });
  }
});

it.each(["coder", "tester", "add-tests"])("continues from %s to review with an already-staged retirement", async (step) => {
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const previousPlans = process.env.KJ_PLANS_DIR; const previousExit = process.exitCode;
  const plans = fs.mkdtempSync(path.join(os.tmpdir(), "kj-retired-plans-")); process.env.KJ_PLANS_DIR = plans;
  try {
    git("init", "-q", "-b", "main"); put(".gitignore", ".karajan/\n"); put(OLD, "MARKER_OLD\n"); put("src/feature.js", "MARKER_BASE\n");
    git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6029");
    await savePlan(dir, { planId: "p-6029", version: 2, hus: [{ id: "hu_6029", short_id: "HU-6029", title: "MARKER_CARD", status: "running", task_type: step === "add-tests" ? "add-tests" : "sw", acceptance_criteria: ["Given MARKER_AC"] }] });
    fs.rmSync(path.join(dir, OLD)); git("add", OLD);
    const files = [{ path: "tests/new.test.js", sha256: "unused" }];
    put("tests/new.test.js", "MARKER_NEW\n");
    put(".karajan/harness/test-contract/HU-6029.json", JSON.stringify({ card: "HU-6029", red: "verified", files, retired: [OLD] }));
    if (step === "tester") { put("src/feature.js", "MARKER_CHANGED\n"); git("add", "src/feature.js"); }
    const launch = vi.fn(async () => ({ ok: true }));
    const options = { config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } } }, flags: { card: "HU-6029", base: "main" }, deps: { launch } };
    const result = step === "coder"
      ? await cycleCode({ ...options, run: async () => { put("src/feature.js", "MARKER_CHANGED\n"); return { ok: true }; } })
      : await cycleTest({ ...options, run: async () => ({ ok: true, red: step === "add-tests" ? "green" : "verified", files, retired: [OLD] }) });
    expect(result.cycle.stop).toBeUndefined();
    const spec = launch.mock.calls[0]?.[0]; expect(typeof spec === "string" ? spec : spec?.command).toBe("kj review --staged --cycle");
    expect(git("diff", "--cached", "--name-only")).toContain("tests/new.test.js");
    expect(git("diff", "--cached", "--name-status")).toContain(`D\t${OLD}`);
    if (step !== "add-tests") expect(git("diff", "--cached", "--name-only")).toContain("src/feature.js");
  } finally {
    process.exitCode = previousExit; if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(plans, { recursive: true, force: true });
  }
});
