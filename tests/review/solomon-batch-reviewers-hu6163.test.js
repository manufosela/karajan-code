// HU-6163 (R-1): batched reviews record every reviewer that answered a batch and Solomon treats all of them as sides.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DIFF_CLIP_CHARS } from "../../src/prompts/diff-clip.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { arbiterCandidates, reviewSides } from "../../src/review/solomon-family.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const fileDiff = (name) => {
  const lines = [`diff --git a/${name} b/${name}`, "--- /dev/null", `+++ b/${name}`, "@@ -0,0 +1,400 @@"];
  for (let i = 0; lines.join("\n").length < Math.floor(DIFF_CLIP_CHARS * 0.6); i += 1) {
    lines.push(`+const MARKER_LINE_${i} = "${"x".repeat(40)}";`);
  }
  return lines.join("\n");
};

const BIG_DIFF = [fileDiff("src/a.js"), fileDiff("src/b.js"), fileDiff("src/c.js")].join("\n");
const APPROVE = JSON.stringify({
  approved: true,
  blocking_issues: [],
  non_blocking_suggestions: [],
  summary: "MARKER_HU6163_BATCH_OK",
  confidence: 0.9,
});
const CONFIG = {
  roles: {
    coder: { provider: "claude" },
    reviewer: { provider: "codex", model: "gpt-5.4", fallback: { provider: "agy", model: "gemini-3-pro" } },
    solomon: { provider: "agy", model: "gemini-3-pro" },
  },
};

let dir, karajanHome;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-batch-"));
  karajanHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-batch-home-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

async function runBatchedReviewWithFirstBatchFailover() {
  const calls = [];
  let codexCalls = 0;
  const createAgentFn = vi.fn((provider, cfg) => {
    calls.push([provider, cfg?.roles?.reviewer?.model ?? null]);
    return {
      reviewTask: vi.fn(async () => {
        if (provider === "codex" && codexCalls++ === 0) {
          return { ok: false, error: "429 rate limit exceeded" };
        }
        return { ok: true, output: APPROVE };
      }),
    };
  });
  const record = await runOneShotReview({
    diff: BIG_DIFF,
    task: "MARKER_HU6163_BATCH_TASK",
    config: CONFIG,
    logger: createNoopLogger(),
    projectDir: dir,
    hostAgent: "claude",
    createAgentFn,
    detectAgents: async () => [{ name: "claude", available: true }, { name: "codex", available: true }, { name: "agy", available: true }],
    candidateStatusFn: async () => [],
    recordActive: vi.fn(),
    env: {},
  });
  return { record, calls };
}

describe("batched review batchReviewers and Solomon sides (HU-6163)", () => {
  it("keeps the last batch reviewer in reviewer and lists every batch reviewer once in answer order", async () => {
    const { record, calls } = await runBatchedReviewWithFirstBatchFailover();
    expect(calls).toEqual([
      ["codex", "gpt-5.4"],
      ["agy", "gemini-3-pro"],
      ["codex", "gpt-5.4"],
      ["codex", "gpt-5.4"],
    ]);
    expect(record.batches).toBe(3);
    expect(record.reviewer).toBe("codex");
    expect(record.model).toBe("gpt-5.4");
    expect(record.batchReviewers).toEqual([
      { reviewer: "agy", model: "gemini-3-pro" },
      { reviewer: "codex", model: "gpt-5.4" },
    ]);
  });

  it("bars the first batch's backup from arbitrating even as declared Solomon, unless batchReviewers is absent", async () => {
    const { record } = await runBatchedReviewWithFirstBatchFailover();
    const installed = ["claude", "codex", "agy", "opencode"];

    const withBatches = reviewSides(CONFIG, [record]);
    const candidatesWithBatches = arbiterCandidates(CONFIG, { hostAgent: "claude", reviewers: withBatches, installed });
    expect(withBatches).toEqual([
      { provider: "codex", model: "gpt-5.4", ran: true },
      { provider: "agy", model: "gemini-3-pro", ran: true },
    ]);
    expect(candidatesWithBatches).not.toContain("agy");
    expect(candidatesWithBatches).toEqual(["opencode"]);

    const { batchReviewers: _omitted, ...withoutBatchesRecord } = record;
    const withoutBatches = reviewSides(CONFIG, [withoutBatchesRecord]);
    const candidatesWithoutBatches = arbiterCandidates(CONFIG, { hostAgent: "claude", reviewers: withoutBatches, installed });
    expect(withoutBatches).toEqual([{ provider: "codex", model: "gpt-5.4", ran: true }]);
    expect(candidatesWithoutBatches).toEqual(["agy", "opencode"]);
  });

  it.each([
    ["missing", {}],
    ["null", { batchReviewers: null }],
    ["string", { batchReviewers: "agy" }],
    ["object", { batchReviewers: { reviewer: "agy", model: "gemini-3-pro" } }],
  ])("reads only the record's own reviewer when batchReviewers is %s", (_kind, extra) => {
    const record = { reviewer: "codex", model: "gpt-5.4", ...extra };
    const sides = reviewSides(CONFIG, [record]);
    const candidates = arbiterCandidates(CONFIG, {
      hostAgent: "claude",
      reviewers: sides,
      installed: ["claude", "codex", "agy", "opencode"],
    });
    expect(sides).toEqual([{ provider: "codex", model: "gpt-5.4", ran: true }]);
    expect(candidates).toEqual(["agy", "opencode"]);
  });
});
