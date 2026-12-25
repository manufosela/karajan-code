// HU-6115: read-only roles launched on claude via reviewTask (commiter, card-writer, pr-writer,
// reviewer) must carry KJ_POLICY_ROLE so the Sentinel hook leaves no mark in kj-lanes and never
// locks the host out of its own lane.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../../src/agents/claude-agent.js";
import { clearBinCache } from "../../src/agents/resolve-bin.js";
import { commitCommand } from "../../src/commands/commit.js";
import { writeIdentity } from "../../src/identity/store.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { baseAgentConfig } from "../_fixtures/agents.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const KJ_HOOK = fileURLToPath(new URL("../../bin/kj-hook.js", import.meta.url));
const DROPPED_VARS = new Set([
  "KJ_POLICY_ROLE",
  "KJ_CARD",
  "KJ_GIT_DIFF_PINNED",
  "CLAUDE_PROJECT_DIR",
  "CLAUDECODE",
  "KJ_SENTINEL_OFF",
  "KARAJAN_HOME",
  "KJ_HOME",
  "LANG",
  "LC_ALL",
  "LC_MESSAGES",
  "LANGUAGE",
]);

let treeKjBin;
let tmp, main, lane, fakeBin, traceFile, claudeCfgFile, plansDir, karajanHome, savedEnv;

const dropInheritedEnv = (extra = {}) => {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_") && !DROPPED_VARS.has(k)),
  );
  return { ...base, ...extra };
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.email=marker@example.com", "-c", "user.name=MARKER_AUTHOR", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: dropInheritedEnv({
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    }),
  });

const readLaneMarks = (mainDir) => {
  const dir = path.join(mainDir, ".git", "kj-lanes");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith("session-"))
    .map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }));
};

const clearLaneMarks = (mainDir) => {
  fs.rmSync(path.join(mainDir, ".git", "kj-lanes"), { recursive: true, force: true });
};

const runSentinelHook = (projectDir, payload, extraEnv = {}) =>
  spawnSync(process.execPath, [KJ_HOOK, "pretooluse-sentinel"], {
    cwd: payload.cwd ?? projectDir,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: dropInheritedEnv({
      PATH: process.env.PATH,
      KARAJAN_HOME: karajanHome,
      LANG: "es_ES.UTF-8",
      LC_ALL: "es_ES.UTF-8",
      CLAUDE_PROJECT_DIR: projectDir,
      ...extraEnv,
    }),
  });

const writeFakeClaude = ({ binDir, hookScript, projectDir, laneDir, tracePath, cfgPath }) => {
  fs.mkdirSync(binDir, { recursive: true });
  const jsPath = path.join(binDir, "fake-claude.mjs");
  const script = `
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

let stdin = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) stdin += chunk;

const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(cfgPath)}, "utf8"));
const payload = {
  session_id: cfg.sessionId || "MARKER_FAKE_CLAUDE_SID_HU6115",
  tool_name: "Read",
  tool_input: { file_path: path.join(${JSON.stringify(laneDir)}, "notes.md") },
  cwd: ${JSON.stringify(laneDir)},
};
const hookRes = spawnSync(process.execPath, [${JSON.stringify(hookScript)}, "pretooluse-sentinel"], {
  cwd: ${JSON.stringify(laneDir)},
  input: JSON.stringify(payload),
  encoding: "utf8",
  env: { ...process.env, CLAUDE_PROJECT_DIR: ${JSON.stringify(projectDir)} },
});
fs.writeFileSync(${JSON.stringify(tracePath)}, JSON.stringify({
  kjPolicyRole: process.env.KJ_POLICY_ROLE ?? null,
  extraMarker: process.env.MARKER_EXTRA_HU6115 ?? null,
  hookStatus: hookRes.status,
  hookStderr: hookRes.stderr,
  promptLen: stdin.length,
}));
const result = cfg.result ?? "MARKER_REVIEW_OK_HU6115";
fs.writeSync(2, JSON.stringify({ type: "result", result }) + "\\n");
`;
  fs.writeFileSync(jsPath, script);
  fs.writeFileSync(
    path.join(binDir, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`,
    { mode: 0o755 },
  );
};

beforeAll(() => {
  treeKjBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6115-bin-"));
  fs.writeFileSync(
    path.join(treeKjBin, "kj"),
    `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`,
    { mode: 0o755 },
  );
});

afterAll(() => fs.rmSync(treeKjBin, { recursive: true, force: true }));

beforeEach(() => {
  savedEnv = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("GIT_") || DROPPED_VARS.has(key)) delete process.env[key];
  }

  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6115-lane-")));
  karajanHome = path.join(tmp, "karajan-home");
  fs.mkdirSync(karajanHome, { recursive: true });
  fs.writeFileSync(path.join(karajanHome, "kj.config.yml"), "language: es\n");

  fakeBin = path.join(tmp, "fake-bin");
  traceFile = path.join(tmp, "claude-trace.json");
  claudeCfgFile = path.join(tmp, "claude-cfg.json");
  plansDir = path.join(tmp, "plans");
  main = path.join(tmp, "main");
  lane = path.join(tmp, "lane");

  fs.mkdirSync(main, { recursive: true });
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "--local", "user.name", "MARKER_AUTHOR");
  git(main, "config", "--local", "user.email", "marker@example.com");
  fs.writeFileSync(path.join(main, ".gitignore"), ".karajan/\n.karajan/identity.local.yml\nnode_modules/\n");
  fs.writeFileSync(path.join(main, "notes.md"), "MARKER_NOTE_INIT_HU6115\n");
  git(main, "add", ".gitignore", "notes.md");
  git(main, "commit", "-q", "-m", "chore: init");
  git(main, "worktree", "add", "-q", "-b", "fix/HU-6115-demo", lane);

  fs.writeFileSync(claudeCfgFile, JSON.stringify({ sessionId: "MARKER_FAKE_CLAUDE_SID_HU6115", result: "MARKER_REVIEW_OK_HU6115" }));
  writeFakeClaude({ binDir: fakeBin, hookScript: KJ_HOOK, projectDir: main, laneDir: lane, tracePath: traceFile, cfgPath: claudeCfgFile });

  process.env.PATH = `${fakeBin}${path.delimiter}${treeKjBin}${path.delimiter}${savedEnv.PATH ?? ""}`;
  process.env.KARAJAN_HOME = karajanHome;
  process.env.LANG = "es_ES.UTF-8";
  process.env.LC_ALL = "es_ES.UTF-8";
  process.env.KJ_PLANS_DIR = plansDir;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  clearBinCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  clearBinCache();
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  for (const [key, val] of Object.entries(savedEnv)) process.env[key] = val;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("ClaudeAgent.reviewTask lane isolation via KJ_POLICY_ROLE (HU-6115)", () => {
  it.each(["commiter", "card-writer", "pr-writer", undefined])(
    "reviewTask(role=%s) sets KJ_POLICY_ROLE, leaves no mark in kj-lanes, and keeps the lane open for the host",
    async (role) => {
      const expectedRole = role ?? "reviewer";
      const fakeSid = "MARKER_FAKE_CLAUDE_SID_HU6115";
      const hostSid = "MARKER_HOST_SID_HU6115";
      fs.writeFileSync(claudeCfgFile, JSON.stringify({ sessionId: fakeSid, result: "MARKER_REVIEW_OK_HU6115" }));
      const readInLane = {
        session_id: fakeSid,
        tool_name: "Read",
        tool_input: { file_path: path.join(lane, "notes.md") },
        cwd: lane,
      };
      const hostCmdInLane = {
        session_id: hostSid,
        tool_name: "Bash",
        tool_input: { command: `git -C ${lane} add notes.md` },
        cwd: lane,
      };

      const cfg = { ...baseAgentConfig(), security: { env_passthrough: ["MARKER_EXTRA_HU6115"] } };
      const result = await new ClaudeAgent("claude", cfg, createNoopLogger()).reviewTask({
        prompt: "MARKER_PROMPT_HU6115",
        ...(role ? { role } : {}),
        env: { MARKER_EXTRA_HU6115: "MARKER_KEEP_HU6115" },
      });

      const trace = JSON.parse(fs.readFileSync(traceFile, "utf8"));
      const marksAfterReview = readLaneMarks(main);
      const hostRes = runSentinelHook(main, hostCmdInLane);

      expect(result.ok).toBe(true);
      expect(marksAfterReview).toEqual([]);
      expect(hostRes.status).toBe(0);
      expect(hostRes.stderr).not.toMatch(/otra sesi[oó]n viva|another live session/i);
      expect(trace.kjPolicyRole).toBe(expectedRole);
      expect(trace.extraMarker).toBe("MARKER_KEEP_HU6115");
      expect(trace.hookStatus).toBe(0);

      // Control check: an identical Read inside the lane WITHOUT KJ_POLICY_ROLE leaves a mark and locks the host out.
      clearLaneMarks(main);
      const untaggedHook = runSentinelHook(main, { ...readInLane, session_id: "MARKER_UNTAGGED_SID_HU6115" });
      const marksAfterUntagged = readLaneMarks(main);
      const hostBlocked = runSentinelHook(main, hostCmdInLane);

      expect(untaggedHook.status).toBe(0);
      expect(marksAfterUntagged).toEqual([expect.objectContaining({ sid: "MARKER_UNTAGGED_SID_HU6115", lane })]);
      expect(hostBlocked.status).toBe(2);
      expect(hostBlocked.stderr).toMatch(/otra sesi[oó]n viva|another live session/i);
    },
  );

  it("kj commit --card with claude runs commiter inside the lane without locking the host out of its next command", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    writeIdentity(lane, { gh_user: "marker-gh", git_email: "marker@example.com" });
    fs.writeFileSync(path.join(lane, "notes.md"), "MARKER_UPDATED_HU6115\n");
    git(lane, "add", "notes.md");
    const diff = git(lane, "diff", "--cached");
    await saveVerdict(lane, diff, { verdict: "approved", reviewer: "codex" });
    await savePlan(lane, {
      planId: "plan-hu6115",
      version: 2,
      hus: [{
        id: "hu_6115",
        short_id: "HU-6115",
        title: "MARKER_CARD_TITLE_HU6115",
        status: "running",
        acceptance_criteria: ["Given MARKER_GIVEN, when MARKER_WHEN, then MARKER_THEN"],
      }],
    });

    fs.writeFileSync(claudeCfgFile, JSON.stringify({
      sessionId: "MARKER_COMMITER_SID_HU6115",
      result: JSON.stringify({ header: "fix: MARKER_COMMIT_HU6115", body: "" }),
    }));

    const committed = await commitCommand({
      config: { projectDir: lane, coder: "claude", roles: { coder: { provider: "claude" } } },
      flags: { card: "HU-6115", base: "main", json: true },
    });

    const trace = JSON.parse(fs.readFileSync(traceFile, "utf8"));
    const marksAfterCommit = readLaneMarks(main);
    const hostRes = runSentinelHook(main, {
      session_id: "MARKER_HOST_SID_HU6115",
      tool_name: "Bash",
      tool_input: { command: `git -C ${lane} add notes.md` },
      cwd: lane,
    });

    expect(committed.header).toBe("fix: MARKER_COMMIT_HU6115");
    expect(marksAfterCommit).toEqual([]);
    expect(hostRes.status).toBe(0);
    expect(hostRes.stderr).not.toMatch(/otra sesi[oó]n viva|another live session/i);
    expect(trace.kjPolicyRole).toBe("commiter");
  });
});
