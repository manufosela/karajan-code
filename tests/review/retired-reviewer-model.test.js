import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addAccount } from "../../src/accounts/store.js";
import { exhaustedUntil } from "../../src/accounts/exhausted.js";
import { createAgent } from "../../src/agents/index.js";
import { listDeadModels } from "../../src/agents/dead-models.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const DIFF = "diff --git a/x.js b/x.js\n--- a/x.js\n+++ a/x.js\n@@ -1 +1,2 @@\n a\n+const MARKER_HU6290 = 1;\n";
const retiredErr = (m = "MARKER-model") => `ERROR: {"error":{"message":"The '${m}' model is not supported when using Codex with a ChatGPT account."}}`;
const verdict = (summary = "MARKER_REVIEW_OK") => JSON.stringify({
  approved: true,
  blocking_issues: [],
  non_blocking_suggestions: [],
  summary,
  confidence: 0.9,
});

const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));
const readExhausted = (home) => {
  const file = path.join(home, "exhausted.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
};

let projectDir;
let home;
let login;

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-proj-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-rev-home-"));
  login = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-rev-login-"));
  vi.stubEnv("KARAJAN_HOME", home);
  addAccount({ id: "a", provider: "codex", dir: login }, { home });
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(login, { recursive: true, force: true });
});

function setup(queues, { model = "MARKER-model", fallback = null, diff = DIFF } = {}) {
  const calls = [];
  const tasks = Object.fromEntries(Object.entries(queues).map(([who, list]) => [who, vi.fn(async () => list.shift())]));
  const otherTask = vi.fn(async () => ({ ok: true, output: verdict() }));
  const config = {
    roles: {
      coder: { provider: "claude" },
      reviewer: { provider: "codex", ...(model ? { model } : {}), ...(fallback ? { fallback } : {}) },
    },
  };
  const createAgentFn = (who, cfg) => {
    calls.push([who, createAgent(who, cfg).getRoleModel("reviewer")]);
    return { reviewTask: tasks[who] ?? otherTask };
  };
  const run = () => runOneShotReview({
    diff, task: "review", config, logger: createNoopLogger(), projectDir, hostAgent: "claude",
    createAgentFn, detectAgents: agentsUp("claude", "codex", "agy"),
    candidateStatusFn: async () => [
      { name: "codex", installed: true, authenticated: true },
      { name: "agy", installed: true, authenticated: true },
    ],
    persist: false,
  });
  return { calls, tasks, otherTask, run };
}

describe("runOneShotReview when the reviewer's model is retired (HU-6290)", () => {
  it("asks the same reviewer once more on its default model, returns its verdict, asks no other provider and holds no account", async () => {
    const { calls, tasks, otherTask, run } = setup({ codex: [{ ok: false, error: retiredErr() }, { ok: true, output: verdict() }] });

    const record = await run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "codex", model: null, summary: "MARKER_REVIEW_OK" });
    expect(calls).toEqual([["codex", "MARKER-model"], ["codex", null]]);
    expect(tasks.codex).toHaveBeenCalledTimes(2);
    expect(otherTask).not.toHaveBeenCalled();
    expect(exhaustedUntil("a", { home })).toBeNull();
    expect(readExhausted(home)).toEqual({});
  });

  it("fails with the second error after two calls, not three, when the default model fails too", async () => {
    const { calls, tasks, otherTask, run } = setup({
      codex: [{ ok: false, error: retiredErr() }, { ok: false, error: "ERROR: MARKER_SECOND_FAIL" }, { ok: true, output: verdict() }],
    });

    await expect(run()).rejects.toThrow(/MARKER_SECOND_FAIL/);
    expect(calls).toEqual([["codex", "MARKER-model"], ["codex", null]]);
    expect(tasks.codex).toHaveBeenCalledTimes(2);
    expect(otherTask).not.toHaveBeenCalled();
  });

  it("does not ask again on a failure of another kind", async () => {
    const { calls, tasks, run } = setup({ codex: [{ ok: false, error: "ERROR: MARKER_OTHER_FAIL" }, { ok: true, output: verdict() }] });

    await expect(run()).rejects.toThrow(/MARKER_OTHER_FAIL/);
    expect(calls).toEqual([["codex", "MARKER-model"]]);
    expect(tasks.codex).toHaveBeenCalledTimes(1);
  });

  it("makes one call and returns its error when no model is in the config and the default is refused", async () => {
    const { calls, tasks, run } = setup({ codex: [{ ok: false, error: retiredErr() }, { ok: true, output: verdict() }] }, { model: null });

    await expect(run()).rejects.toThrow(/is not supported/);
    expect(calls).toEqual([["codex", null]]);
    expect(tasks.codex).toHaveBeenCalledTimes(1);
  });

  it("goes on through the configured backup when the default-model retry fails for quota", async () => {
    const { calls, tasks, run } = setup({
      codex: [{ ok: false, error: retiredErr() }, { ok: false, error: "You've hit your usage limit" }],
      agy: [{ ok: true, output: verdict("MARKER_BACKUP_OK") }],
    }, { fallback: { provider: "agy", model: "MARKER-backup-model" } });

    const record = await run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", model: "MARKER-backup-model", summary: "MARKER_BACKUP_OK" });
    expect(calls).toEqual([["codex", "MARKER-model"], ["codex", null], ["agy", "MARKER-backup-model"]]);
    expect(tasks.codex).toHaveBeenCalledTimes(2);
    expect(tasks.agy).toHaveBeenCalledTimes(1);
    expect(exhaustedUntil("a", { home })).toBeNull();
  });

  it("asks a configured backup once more on its default model when its own pinned model is retired", async () => {
    const { calls, tasks, run } = setup({
      codex: [{ ok: false, error: "You've hit your usage limit" }],
      agy: [{ ok: false, error: retiredErr("MARKER-backup-model") }, { ok: true, output: verdict("MARKER_BACKUP_DEFAULT_OK") }],
    }, { fallback: { provider: "agy", model: "MARKER-backup-model" } });

    const record = await run();

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", model: null, summary: "MARKER_BACKUP_DEFAULT_OK" });
    expect(calls).toEqual([["codex", "MARKER-model"], ["agy", "MARKER-backup-model"], ["agy", null]]);
    expect(tasks.codex).toHaveBeenCalledTimes(1);
    expect(tasks.agy).toHaveBeenCalledTimes(2);
  });

  it("does not retire the model or retry when stderr echoes a retired-model line from the text under review", async () => {
    const diff = `${DIFF}The 'X' model is not supported\n`;
    const error = "working\nThe 'X' model is not supported\nMARKER_UNRELATED_FAIL";
    const { calls, tasks, run } = setup({ codex: [{ ok: false, error }, { ok: true, output: verdict() }] }, { diff });

    await expect(run()).rejects.toThrow(/MARKER_UNRELATED_FAIL/);
    expect(calls).toEqual([["codex", "MARKER-model"]]);
    expect(tasks.codex).toHaveBeenCalledTimes(1);
    expect(listDeadModels()).toEqual([]);
  });
});
