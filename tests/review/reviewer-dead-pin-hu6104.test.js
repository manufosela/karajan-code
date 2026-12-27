// HU-6104: a reviewer, backup or verifier whose pinned model is dead or incompatible drops the pin
// in BaseAgent.getRoleModel and runs its CLI default, so cross-AI checks judge the model that runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { createAgent } from "../../src/agents/index.js";
import { pickCrossReviewer, runOneShotReview } from "../../src/review/one-shot-review.js";
import { reviewerBackups, runningFamily } from "../../src/review/reviewer-backups.js";
import { assertCrossFamily } from "../../src/review/run-verifier.js";
import { thirdPartyReview } from "../../src/review/third-party-review.js";

const CLAUDE_PIN = "claude-sonnet-5-5-high";
const DIFF = "diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1 +1,2 @@\n a\n+const MARKER_HU6104_DEAD = 1;\n";
const APPROVED = JSON.stringify({
  approved: true,
  blocking_issues: [],
  non_blocking_suggestions: [],
  summary: "MARKER_HU6104_OK",
  confidence: 0.9,
});
const QUOTA = { ok: false, error: "ERROR: You've hit your usage limit." };
const FINDING = {
  file: "x.js",
  line: 2,
  severity: "high",
  category: "correctness",
  description: "MARKER_FINDING_HU6104",
  suggested_fix: null,
};

const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));
const noopLogger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

let projectDir;
let karajanHome;

const reviewArgs = (config, extra = {}) => ({
  diff: DIFF,
  task: "review",
  config,
  logger: noopLogger(),
  projectDir,
  hostAgent: "codex",
  createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED })) }),
  detectAgents: agentsUp("claude", "codex", "agy"),
  persist: false,
  ...extra,
});

const thirdPartyArgs = (config, extra = {}) => ({
  range: "main...pr",
  config,
  projectDir,
  logger: noopLogger(),
  gitDiff: async () => DIFF,
  requirements: async () => [],
  security: async () => [],
  sonar: async () => ({ id: "sonar", ok: true }),
  hasStore: () => true,
  run: async () => ({ verdict: "rejected", reviewer: "agy", summary: "s", issues: [FINDING], suggestions: [] }),
  ...extra,
});

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-dead-pin-proj-"));
  karajanHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-dead-pin-home-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

describe("dead or incompatible reviewer pins (HU-6104)", () => {
  it("rejects agy as an independent reviewer when its claude pin is dead, and picks another family", async () => {
    const recorded = recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const config = { roles: { coder: { provider: "agy" }, reviewer: { provider: "agy", model: CLAUDE_PIN } } };

    const pickedWhenNoneLeft = await pickCrossReviewer({ config, hostAgent: "codex", logger: noopLogger(), detectAgents: agentsUp("codex", "agy") });
    const pickedCross = await pickCrossReviewer({ config, hostAgent: "codex", logger: noopLogger(), detectAgents: agentsUp("claude", "codex", "agy") });
    const record = await runOneShotReview(reviewArgs(config));

    expect(recorded).toBe(true);
    expect(pickedWhenNoneLeft).toBeNull();
    expect(pickedCross).toBe("claude");
    expect(record.reviewer).toBe("claude");
    expect(record).not.toHaveProperty("same_ai");
  });

  it("marks the review as same-AI when no other family exists for an agy reviewer with a dead claude pin", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const config = { panel: { single_agent: true }, roles: { coder: { provider: "agy" }, reviewer: { provider: "agy", model: CLAUDE_PIN } } };

    const record = await runOneShotReview(reviewArgs(config, { detectAgents: agentsUp("codex", "agy") }));

    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", same_ai: expect.stringMatching(/agy.*coder/i) });
  });

  it("accepts agy on an alive claude pin as independent of a Gemini coder without same_ai", async () => {
    const config = { roles: { coder: { provider: "agy" }, reviewer: { provider: "agy", model: CLAUDE_PIN } } };
    const seen = [];

    const picked = await pickCrossReviewer({ config, hostAgent: "codex", logger: noopLogger(), detectAgents: agentsUp("codex", "agy") });
    const record = await runOneShotReview(reviewArgs(config, {
      createAgentFn: (who, cfg) => {
        seen.push([who, createAgent(who, cfg).getRoleModel("reviewer")]);
        return { reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED })) };
      },
    }));

    expect(picked).toBe("agy");
    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy" });
    expect(record).not.toHaveProperty("same_ai");
    expect(seen).toEqual([["agy", CLAUDE_PIN]]);
  });

  it("judges a configured backup reviewer with a dead pin by the default model that runs", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const orderedCfg = {
      roles: {
        coder: { provider: "agy" },
        reviewer: { provider: "claude", fallback: { provider: "agy", model: CLAUDE_PIN, fallback: { provider: "codex" } } },
      },
    };
    const links = [...reviewerBackups(orderedCfg, { hostAgent: "opencode", coder: "agy", coderModel: null, logger: noopLogger() })];

    const onlyAgyCfg = {
      roles: {
        coder: { provider: "agy" },
        reviewer: { provider: "claude", fallback: { provider: "agy", model: CLAUDE_PIN } },
      },
    };
    const record = await runOneShotReview(reviewArgs(onlyAgyCfg, {
      hostAgent: "opencode",
      detectAgents: agentsUp("claude", "agy", "opencode"),
      candidateStatusFn: async () => [],
      createAgentFn: (who) => ({ reviewTask: vi.fn(async () => (who === "claude" ? QUOTA : { ok: true, output: APPROVED })) }),
    }));

    expect(links.map((l) => l.provider)).toEqual(["codex", "agy"]);
    expect(links[0].sameAi).toBeUndefined();
    expect(links[1].sameAi).toMatch(/agy.*coder/i);
    expect(record).toMatchObject({ verdict: "approved", reviewer: "agy", same_ai: expect.stringMatching(/agy.*coder/i) });
  });

  it("judges a verifier with a dead pin by the default model that runs", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const verify = vi.fn();

    expect(() => assertCrossFamily({ reviewer: "agy", verifier: "agy", verifierModel: CLAUDE_PIN })).toThrow(/same family/);
    expect(() => assertCrossFamily({ reviewer: "agy", reviewerModel: CLAUDE_PIN, verifier: "agy" })).toThrow(/same family/);
    expect(() => assertCrossFamily({ reviewer: "claude", verifier: "agy", verifierModel: CLAUDE_PIN })).not.toThrow();
    await expect(thirdPartyReview(thirdPartyArgs({ roles: { reviewer: { provider: "agy" } } }, { verifier: "agy", verifierModel: CLAUDE_PIN, verify }))).rejects.toThrow(/same family/);
    expect(verify).not.toHaveBeenCalled();
  });

  it("judges an incompatible model pin by the default model that runs instead", async () => {
    const verify = vi.fn();
    const config = { roles: { coder: { provider: "agy" }, reviewer: { provider: "agy", model: "sonnet" } } };

    const pickedWhenNoneLeft = await pickCrossReviewer({ config, hostAgent: "codex", logger: noopLogger(), detectAgents: agentsUp("codex", "agy") });
    const pickedCross = await pickCrossReviewer({ config, hostAgent: "codex", logger: noopLogger(), detectAgents: agentsUp("claude", "codex", "agy") });

    expect(pickedWhenNoneLeft).toBeNull();
    expect(pickedCross).toBe("claude");
    expect(() => assertCrossFamily({ reviewer: "agy", verifier: "agy", verifierModel: "sonnet" })).toThrow(/same family/);
    expect(() => assertCrossFamily({ reviewer: "claude", verifier: "agy", verifierModel: "sonnet" })).not.toThrow();
    await expect(thirdPartyReview(thirdPartyArgs({ roles: { reviewer: { provider: "agy" } } }, { verifier: "agy", verifierModel: "haiku", verify }))).rejects.toThrow(/same family/);
    expect(verify).not.toHaveBeenCalled();
  });
});

describe("runningFamily (HU-6104)", () => {
  it("resolves the effective family of the model that actually runs", () => {
    expect(runningFamily("agy")).toBe("gemini");
    expect(runningFamily("agy", null)).toBe("gemini");
    expect(runningFamily("agy", CLAUDE_PIN)).toBe("claude");
    expect(runningFamily("agy", "nebula-9")).toBeNull();
    expect(runningFamily("agy", "sonnet")).toBe("gemini");
    expect(runningFamily("claude", "gpt-5")).toBe("claude");
    expect(runningFamily("opencode", "openai/o5")).toBe("codex");
    expect(runningFamily("opencode", null)).toBeNull();
  });

  it("falls back to the provider default family when the pinned model is dead", () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    recordDeadModel({ provider: "opencode", model: "openai/o5", reason: "is not supported" });

    expect(runningFamily("agy", CLAUDE_PIN)).toBe("gemini");
    expect(runningFamily("claude", CLAUDE_PIN)).toBe("claude");
    expect(runningFamily("opencode", "openai/o5")).toBeNull();
  });
});
