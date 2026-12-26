// #6168: kj review in a lane without a Sentinel created .karajan/harness for its notebook hint, and the pre-commit
// hook, which takes that folder for an installed Sentinel, refused the commit the review had just approved.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { SHEBANG, hookBody } from "../../src/harden/hook-templates.js";
import { installSentinelLocally } from "../../src/harden/sentinel-hooks.js";
import { generatePlanId } from "../../src/plan/plan-id.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { CONTRACT_BLOCK } from "../../src/review/gate-gitignore.js";
import { withKarajanHome } from "../../src/utils/paths.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
const [{ createAgent }, { reviewGateCommand }] = await Promise.all([import("../../src/agents/index.js"), import("../../src/commands/review-gate.js")]);

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "fine", confidence: 0.95 });
const SETTINGS = [".claude", "settings.local.json"];

let tmp, home, lane, cwd0, exit0;
const commitEnv = () => ({ ...isolatedGitEnv(), KARAJAN_HOME: home, KJ_HOME: home, KJ_NO_UPDATE_CHECK: "1", PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH}` });
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t"];
const git = (cwd, ...args) => execFileSync("git", [...IDENTITY, ...args], { cwd, env: isolatedGitEnv(), encoding: "utf8" });
const commit = () => spawnSync("git", [...IDENTITY, "commit", "-m", "docs: a second line"], { cwd: lane, env: commitEnv(), encoding: "utf8" });

async function review() {
  const logger = createNoopLoggerWithContext();
  const roles = { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy" } };
  const { verdict } = await withKarajanHome(home, () => reviewGateCommand({ config: { projectDir: lane, coder: "claude", reviewer: "codex", roles }, logger, flags: { staged: true, sonar: false } }));
  return { verdict, hints: logger.info.mock.calls.flat().filter((line) => String(line).includes("kj notebook --card HU-7")) };
}

beforeEach(async () => {
  [cwd0, exit0] = [process.cwd(), process.exitCode];
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "kj-review-no-sentinel-")));
  const main = join(tmp, "main");
  [home, lane] = [join(tmp, "home"), join(tmp, "lane")];
  for (const dir of [main, home, join(tmp, "bin")]) mkdirSync(dir);
  writeFileSync(join(tmp, "bin", "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, ".gitignore"), `${CONTRACT_BLOCK.join("\n")}\n`);
  writeFileSync(join(main, "README.md"), "base\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "init");
  writeFileSync(join(main, ".git", "hooks", "pre-commit"), `${SHEBANG}\n${hookBody("pre-commit", {})}\n`, { mode: 0o755 });
  git(main, "worktree", "add", "-q", "-b", "feat/HU-7-docs", lane);
  writeFileSync(join(lane, "README.md"), "base\nline two\n");
  git(lane, "add", "README.md");
  await withKarajanHome(home, () => savePlan(lane, {
    version: 2, planId: generatePlanId(), name: "backlog", task: "t", status: "ready", createdAt: new Date().toISOString(),
    hus: [{ id: "hu_7", short_id: "HU-7", title: "a card with no notebook", status: "running", complexity: { tier: "standard", reason: "test" } }],
  }));
  createAgent.mockReturnValue({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED, exitCode: 0 })) });
  vi.spyOn(console, "log").mockImplementation(() => {});
  process.chdir(lane);
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("kj review in a lane without a Sentinel (#6168)", () => {
  it("says the notebook hint once, creates no .karajan/harness and its approved commit goes through the pre-commit hook", async () => {
    const [first, second] = [await review(), await review()];

    expect([first.verdict, second.verdict]).toEqual(["approved", "approved"]);
    expect([first.hints.length, second.hints.length]).toEqual([1, 0]);
    expect(existsSync(join(lane, ".karajan", "harness"))).toBe(false);
    expect(git(lane, "status", "--porcelain", "--untracked-files=all", "--", ".karajan")).toBe(""); // the marker is never committed

    const { status, stdout, stderr } = commit();
    expect(stdout + stderr).not.toMatch(/tampered/);
    expect(status).toBe(0);
  });

  it.each([
    ["lost its hooks", () => writeFileSync(join(lane, ...SETTINGS), JSON.stringify({ hooks: {} }))],
    ["is gone", () => rmSync(join(lane, ...SETTINGS))],
  ])("an installed Sentinel whose wiring %s still stops the commit", (_, alter) => {
    expect(installSentinelLocally({ projectDir: lane, logger: createNoopLoggerWithContext() }).wired).toBe(true);
    alter();

    const { status, stdout, stderr } = commit();
    expect(stdout + stderr).toMatch(/the Sentinel is tampered with/);
    expect(status).toBe(1);
  });
});
