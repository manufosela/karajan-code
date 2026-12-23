// HU-6014: a passing add-tests delivery proceeds directly to staged review.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { cycleTest } from "../../src/hu/card-cycle-steps.js";

const CARD = "HU-6014";
const FILES = ["tests/first.test.js", "tests/second.test.js"];
const BODY = "import { expect, it } from 'vitest';\nit('MARKER_PASS', () => expect(1).toBe(1));\n";
let dir, plansDir, previousPlans, previousExit;
const put = (file, body) => { fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const staged = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
const launchCommand = (launch) => { const spec = launch.mock.calls[0]?.[0]; return typeof spec === "string" ? spec : spec?.command; };
const deliver = (red, launch) => cycleTest({
  config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "gemini" } } },
  flags: { card: CARD, base: "main" }, deps: { launch },
  run: async () => {
    const files = FILES.map((file) => { put(file, BODY); return { path: file, sha256: createHash("sha256").update(BODY).digest("hex") }; });
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red, files }));
    return { ok: true, red, files, ranBy: "gemini", tester: { model: "gemini-3-pro" } };
  },
});

beforeEach(async () => {
  previousPlans = process.env.KJ_PLANS_DIR;
  previousExit = process.exitCode;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-add-tests-")));
  plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-cycle-add-plans-"));
  process.env.KJ_PLANS_DIR = plansDir;
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", `feat/${CARD}`);
  await savePlan(dir, { planId: "p-6014", version: 2, hus: [{ id: "hu_6014", short_id: CARD, title: "MARKER_CARD", status: "running", task_type: "add-tests", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.exitCode = previousExit;
  if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previousPlans;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("add-tests card cycle after tester", () => {
  it("stages the tester's files and launches review when they pass", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await deliver("green", launch);
    expect(result.cycle.stop).toBeUndefined();
    expect(launchCommand(launch)).toBe("kj review --staged --cycle");
    expect(staged()).toEqual(FILES);
  });

  it("leaves an unrelated untracked note out of the staged review", async () => {
    put("notes/scratch.md", "MARKER_NOTE\n");
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await deliver("green", launch);
    expect(result.cycle.stop).toBeUndefined();
    expect(launchCommand(launch)).toBe("kj review --staged --cycle");
    expect(staged()).toEqual(FILES);
    expect(git("ls-files", "--others", "--exclude-standard")).toContain("notes/scratch.md");
  });

  it("stops on an unverified red without launching a step", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await deliver("unverified", launch);
    expect(result.cycle).toMatchObject({ stop: "anomaly", reason: expect.stringContaining("could not verify") });
    expect(launch).not.toHaveBeenCalled();
    expect(staged()).toEqual([]);
  });

  it("stops without staging or launching review on another card's branch", async () => {
    git("checkout", "-qb", "feat/HU-9999");
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await deliver("green", launch);
    expect(result.cycle).toMatchObject({ stop: "anomaly" });
    expect(launch).not.toHaveBeenCalled();
    expect(staged()).toEqual([]);
  });
});
