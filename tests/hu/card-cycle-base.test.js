// HU-5923 (ADR 0090): --base propagation across cycle steps (including past review/solomon), stepArgs, and chain-wide process.exitCode.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { CYCLE_COMMANDS, cycleHop, human, stageByName, stepArgs, stepOrAnomaly } from "../../src/hu/card-cycle.js";

let dir, exit0;
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const initRepo = () => {
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("src/a.js", "export const MARKER_BASE = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
};

beforeEach(() => {
  exit0 = process.exitCode;
  process.exitCode = 0;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-card-cycle-base-")));
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(() => {
  process.exitCode = exit0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("card-cycle --base propagation and stepArgs", () => {
  it("builds stepArgs with --base only for kj test, kj code, kj commit and kj pr steps when a base is given", () => {
    expect(stepArgs("code", "HU-1", "develop")).toEqual(["kj", "code", "--card", "HU-1", "--brief", "--cycle", "--base", "develop"]);
    expect(stepArgs("code_retry", "HU-1", "develop")).toEqual(["kj", "code", "--card", "HU-1", "--brief", "--retry", "--cycle", "--base", "develop"]);
    expect(stepArgs("test", "HU-1", "develop")).toEqual(["kj", "test", "--card", "HU-1", "--cycle", "--base", "develop"]);
    expect(stepArgs("test_retry", "HU-1", "develop")).toEqual(["kj", "test", "--card", "HU-1", "--retry", "--cycle", "--base", "develop"]);
    expect(stepArgs("commit", "HU-1", "develop")).toEqual(["kj", "commit", "--card", "HU-1", "--cycle", "--base", "develop"]);
    expect(stepArgs("pr", "HU-1", "develop")).toEqual(["kj", "pr", "--card", "HU-1", "--cycle", "--base", "develop"]);
    expect(stepArgs("review", "HU-1", "develop")).toEqual(["kj", "review", "--staged", "--cycle"]);
    expect(stepArgs("solomon", "HU-1", "develop")).toEqual(["kj", "solomon", "--cycle"]);
    expect(stepArgs("code", "HU-1")).toEqual(["kj", "code", "--card", "HU-1", "--brief", "--cycle"]);
    expect(stepArgs("commit", "HU-1")).toEqual(["kj", "commit", "--card", "HU-1", "--cycle"]);
    expect(stepArgs("pr", "HU-1")).toEqual(["kj", "pr", "--card", "HU-1", "--cycle"]);
  });

  it("carries --base develop from the first step to kj code and past kj review and kj solomon to retries and commit, while review and solomon never carry --base", async () => {
    initRepo();
    const launched = [];
    const launch = vi.fn(async (spec) => { launched.push(spec); return { ok: true }; });
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.test("HU-B1"), agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified", base: "develop" },
      next: "code", launch,
    });
    put("src/a.js", "export const MARKER_BASE = 2;\n");
    stageByName(dir, ["src/a.js"]);
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.code("HU-B1"), agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed", base: "develop" },
      next: "review", launch,
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.review("HU-B1"), agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" },
      next: "code_retry", launch,
    });
    put("src/a.js", "export const MARKER_BASE = 3;\n");
    stageByName(dir, ["src/a.js"]);
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.review("HU-B1"), agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" },
      next: "solomon", launch,
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.solomon("HU-B1"), agent: "gemini", model: "gemini-3-pro", outcome: "ruling approve" },
      next: "test_retry", launch,
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-B1",
      hop: { command: CYCLE_COMMANDS.review("HU-B1"), agent: "codex", model: "gpt-5.3-codex", outcome: "approved" },
      next: "commit", launch,
    });
    const events = readCardEvents(dir, "HU-B1");
    expect(launched[0]).toMatchObject({ command: "kj code --card HU-B1 --brief --cycle --base develop", args: ["kj", "code", "--card", "HU-B1", "--brief", "--cycle", "--base", "develop"] });
    expect(events[0].next).toBe("kj code --card HU-B1 --brief --cycle --base develop");
    expect(launched[1].command).toBe("kj review --staged --cycle");
    expect(launched[1].args).not.toContain("--base");
    expect(launched[2]).toMatchObject({ command: "kj code --card HU-B1 --brief --retry --cycle --base develop", args: ["kj", "code", "--card", "HU-B1", "--brief", "--retry", "--cycle", "--base", "develop"] });
    expect(events[2].next).toBe("kj code --card HU-B1 --brief --retry --cycle --base develop");
    expect(launched[3].command).toBe("kj solomon --cycle");
    expect(launched[3].args).not.toContain("--base");
    expect(launched[4].command).toBe("kj test --card HU-B1 --retry --cycle --base develop");
    expect(launched[5]).toMatchObject({ command: "kj commit --card HU-B1 --cycle --base develop", args: ["kj", "commit", "--card", "HU-B1", "--cycle", "--base", "develop"] });
  });

  it("omits --base from every launched command when no base is given", async () => {
    initRepo();
    const launched = [];
    const launch = vi.fn(async (spec) => { launched.push(spec); return { ok: true }; });
    await cycleHop({
      projectDir: dir, cardId: "HU-B2",
      hop: { command: CYCLE_COMMANDS.test("HU-B2"), agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified", base: null },
      next: "code", launch,
    });
    put("src/a.js", "export const MARKER_NO_BASE = 2;\n");
    stageByName(dir, ["src/a.js"]);
    await cycleHop({
      projectDir: dir, cardId: "HU-B2",
      hop: { command: CYCLE_COMMANDS.code("HU-B2"), agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed", base: null },
      next: "review", launch,
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-B2",
      hop: { command: CYCLE_COMMANDS.review("HU-B2"), agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" },
      next: "code_retry", launch,
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-B2",
      hop: { command: CYCLE_COMMANDS.review("HU-B2"), agent: "codex", model: "gpt-5.3-codex", outcome: "approved" },
      next: "commit", launch,
    });
    expect(launched.map((l) => l.command)).toEqual([
      "kj code --card HU-B2 --brief --cycle",
      "kj review --staged --cycle",
      "kj code --card HU-B2 --brief --retry --cycle",
      "kj commit --card HU-B2 --cycle",
    ]);
    expect(launched.every((l) => !l.command.includes("--base") && !l.args.includes("--base"))).toBe(true);
  });
});

describe("stepOrAnomaly process.exitCode reflects how the chain ended", () => {
  it("leaves exit code 1 when a succeeding first step launches a step that ends as an anomaly or for a person", async () => {
    initRepo();
    process.exitCode = 0;
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-E1",
      hop: { command: CYCLE_COMMANDS.test("HU-E1"), agent: "gemini", model: "gemini-3-pro", base: null },
      run: () => cycleHop({
        projectDir: dir, cardId: "HU-E1",
        hop: { command: CYCLE_COMMANDS.test("HU-E1"), agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified", base: null },
        next: "code", launch: async () => ({ ok: true, exitCode: 1 }),
      }),
    });
    const exitAfterAnomaly = process.exitCode;

    process.exitCode = 0;
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-E2",
      hop: { command: CYCLE_COMMANDS.code("HU-E2"), agent: "claude", model: "claude-sonnet-4-6", base: null },
      run: () => cycleHop({
        projectDir: dir, cardId: "HU-E2",
        hop: { command: CYCLE_COMMANDS.code("HU-E2"), agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed", base: null },
        next: "review",
        launch: async () => {
          await stepOrAnomaly({
            projectDir: dir, cardId: "HU-E2",
            hop: { command: CYCLE_COMMANDS.review("HU-E2"), agent: "codex", model: "gpt-5.3-codex" },
            run: () => cycleHop({
              projectDir: dir, cardId: "HU-E2",
              hop: { command: CYCLE_COMMANDS.review("HU-E2"), agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" },
              stop: human("MARKER_NEEDS_PERSON"),
            }),
          });
          return { ok: true, exitCode: 1 };
        },
      }),
    });
    const exitAfterHuman = process.exitCode;

    expect(exitAfterAnomaly).toBe(1);
    expect(readCardEvents(dir, "HU-E1").at(-1).stop).toBe("anomaly");
    expect(exitAfterHuman).toBe(1);
    expect(readCardEvents(dir, "HU-E2").at(-1).stop).toBe("human");
  });

  it("leaves exit code 0 when a rejected step that set exit code 1 launches a retry that reaches the commit", async () => {
    initRepo();
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-E3",
      hop: { command: CYCLE_COMMANDS.review("HU-E3"), agent: "codex", model: "gpt-5.3-codex" },
      run: () => {
        process.exitCode = 1;
        return cycleHop({
          projectDir: dir, cardId: "HU-E3",
          hop: { command: CYCLE_COMMANDS.review("HU-E3"), agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" },
          next: "code_retry",
          launch: async () => {
            put("src/a.js", "export const MARKER_FIXED = 2;\n");
            stageByName(dir, ["src/a.js"]);
            await stepOrAnomaly({
              projectDir: dir, cardId: "HU-E3",
              hop: { command: CYCLE_COMMANDS.review("HU-E3"), agent: "codex", model: "gpt-5.3-codex" },
              run: () => cycleHop({
                projectDir: dir, cardId: "HU-E3",
                hop: { command: CYCLE_COMMANDS.review("HU-E3"), agent: "codex", model: "gpt-5.3-codex", outcome: "approved" },
                next: "commit",
                launch: async () => {
                  await stepOrAnomaly({
                    projectDir: dir, cardId: "HU-E3",
                    hop: { command: CYCLE_COMMANDS.commit("HU-E3"), agent: "claude", model: "claude-sonnet-4-6" },
                    run: () => cycleHop({
                      projectDir: dir, cardId: "HU-E3",
                      hop: { command: CYCLE_COMMANDS.commit("HU-E3"), agent: "claude", model: "claude-sonnet-4-6", outcome: "committed abc1234" },
                      stop: { stop: "done", reason: "committed abc1234" },
                      extra: { next: "gh pr create --fill --base main" },
                    }),
                  });
                  return { ok: true, exitCode: 0 };
                },
              }),
            });
            return { ok: true, exitCode: 0 };
          },
        });
      },
    });
    expect(process.exitCode).toBe(0);
    expect(readCardEvents(dir, "HU-E3").at(-1)).toMatchObject({ stop: "done", command: CYCLE_COMMANDS.commit("HU-E3") });
  });

  it("rethrows when a step throws and records the chain as an anomaly", async () => {
    initRepo();
    await expect(stepOrAnomaly({
      projectDir: dir, cardId: "HU-E4",
      hop: { command: CYCLE_COMMANDS.code("HU-E4"), agent: "claude", model: "claude-sonnet-4-6" },
      run: async () => { throw new Error("MARKER_STEP_ERROR"); },
    })).rejects.toThrow("MARKER_STEP_ERROR");
    expect(readCardEvents(dir, "HU-E4").at(-1)).toMatchObject({ outcome: "failed", next: null, stop: "anomaly", reason: "MARKER_STEP_ERROR" });
  });
});
