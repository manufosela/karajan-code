import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { nextCommand } from "../../src/commands/next.js";

const CARD = "HU-6014";
const OLD = "tests/old.test.js";
const NEW = "tests/new.test.js";
const SOURCE = "src/feature.js";
const BODY = "import { expect, it } from 'vitest';\nit('MARKER_PASS', () => { expect(1).toBe(1); });\n";
const NO_PR = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

describe("HU-6014 renamed and deleted files", () => {
  let dir, plansDir, previousPlans, previousExit;
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
  const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
  const contract = () => put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "green", files: [{ path: NEW, sha256: createHash("sha256").update(BODY).digest("hex") }] }));
  const next = () => nextCommand({ config: { projectDir: dir }, flags: { card: CARD, base: "main" }, log: () => {}, runGh: NO_PR });

  beforeEach(async () => {
    previousPlans = process.env.KJ_PLANS_DIR;
    previousExit = process.exitCode;
    process.exitCode = undefined;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6014-rename-")));
    plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6014-plans-"));
    process.env.KJ_PLANS_DIR = plansDir;
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    put(OLD, BODY);
    put(SOURCE, "export const MARKER_FEATURE = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", "feat/HU-6014");
    await savePlan(dir, { planId: "p-6014", version: 2, hus: [{ id: "hu_6014", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: "add-tests", acceptance_criteria: ["Given MARKER_AC"] }] });
  });
  afterEach(() => {
    process.exitCode = previousExit;
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(plansDir, { recursive: true, force: true });
  });
  it("directs an unstaged test rename in the green contract to review", async () => {
    fs.renameSync(path.join(dir, OLD), path.join(dir, NEW));
    contract();
    const step = await next();
    expect(step.step).toBe("review");
  });
  it("directs a staged test rename in the green contract to review", async () => {
    fs.renameSync(path.join(dir, OLD), path.join(dir, NEW));
    contract();
    git("add", "-A");
    const step = await next();
    expect(step.step).toBe("review");
  });
  it("does not direct a deleted source file and green contract to review", async () => {
    fs.unlinkSync(path.join(dir, SOURCE));
    put(NEW, BODY);
    contract();
    const step = await next();
    expect(step.step).not.toBe("review");
  });
  it("does not treat a deleted source with identical content as a test rename", async () => {
    git("checkout", "-q", "main");
    put("src/helper.js", BODY);
    git("add", "-A");
    git("commit", "--amend", "-qm", "base");
    git("checkout", "-qB", "feat/HU-6014");
    fs.unlinkSync(path.join(dir, "src/helper.js"));
    put(NEW, BODY);
    contract();
    const step = await next();
    expect(step.step).not.toBe("review");
  });
  it("does not treat a deleted test as a rename to an existing contract test", async () => {
    git("checkout", "-q", "main");
    put(NEW, BODY);
    git("add", "-A");
    git("commit", "--amend", "-qm", "base");
    git("checkout", "-qB", "feat/HU-6014");
    fs.unlinkSync(path.join(dir, OLD));
    const added = "tests/added.test.js";
    const body = "import { expect, it } from 'vitest';\nit('MARKER_ADDED', () => { expect(2).toBe(2); });\n";
    put(added, body);
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "green", files: [
      { path: NEW, sha256: createHash("sha256").update(BODY).digest("hex") },
      { path: added, sha256: createHash("sha256").update(body).digest("hex") },
    ] }));
    const step = await next();
    expect(step.step).not.toBe("review");
  });
  it("does not treat a deleted test without a replacement in the contract as an addition", async () => {
    fs.unlinkSync(path.join(dir, OLD));
    put(NEW, "import { expect, it } from 'vitest';\nit('MARKER_OTHER', () => { expect(2).toBe(2); });\n");
    const body = fs.readFileSync(path.join(dir, NEW), "utf8");
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "green", files: [{ path: NEW, sha256: createHash("sha256").update(body).digest("hex") }] }));
    const step = await next();
    expect(step.step).not.toBe("review");
  });
  it("does not treat two identical deletions as one rename", async () => {
    git("checkout", "-q", "main");
    put("tests/second.test.js", BODY);
    git("add", "-A");
    git("commit", "--amend", "-qm", "base");
    git("checkout", "-qB", "feat/HU-6014");
    fs.unlinkSync(path.join(dir, OLD));
    fs.unlinkSync(path.join(dir, "tests/second.test.js"));
    put(NEW, BODY);
    contract();
    const step = await next();
    expect(step.step).not.toBe("review");
  });
  it("directs deletion of an old test after the contract test was committed to review", async () => {
    put(NEW, BODY);
    git("add", NEW);
    git("commit", "-qm", "add contract test");
    fs.unlinkSync(path.join(dir, OLD));
    contract();
    const step = await next();
    expect(step.step).toBe("review");
  });
});
