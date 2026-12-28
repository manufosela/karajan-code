// HU-6104: coder-runs ledger, kj code recording, cross-AI review with recorded runs, and legacy pin stripping.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgyAgent } from "../../src/agents/agy-agent.js";
import { readCoderRuns, recordCoderRun, recordedCoderChain } from "../../src/hu/coder-runs.js";
import { pickCrossReviewer, runOneShotReview } from "../../src/review/one-shot-review.js";
import { verifyFindings } from "../../src/review/run-verifier.js";
import { thirdPartyReview, thirdPartyReviewCommand } from "../../src/review/third-party-review.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async () => "MARKER_PROMPT_HU6104") }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const { createAgent } = await import("../../src/agents/index.js");
const { resolveCardContext } = await import("../../src/prompts/card-context.js");
const { codeCommand } = await import("../../src/commands/code.js");

const CLAUDE = "claude-sonnet-5-5-high";
const DIFF = "diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1 +1,2 @@\n a\n+const MARKER_HU6104 = 1;\n";
const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 });
const ALL_UP = async () => ["claude", "codex", "agy", "opencode"].map((name) => ({ name, available: true }));
const NO_OPENCODE = async () => ["claude", "codex", "agy"].map((name) => ({ name, available: true }));

const modelPins = (who, cfg) => ({
  who,
  role: cfg?.roles?.reviewer?.model ?? null,
  legacy: cfg?.reviewer_options?.model ?? null,
  resolved: new AgyAgent("agy", cfg, { warn: vi.fn() }).getRoleModel("reviewer"),
});

let dir;
const initRepo = () => {
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "app.js"), "export const v = 1;\n");
  git("add", "app.js");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-coder-runs-hu6104-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("coder-runs ledger (HU-6104)", () => {
  it("records one entry per agent and model pair in order and ignores repeats", () => {
    const logger = createNoopLoggerWithContext();
    recordCoderRun(dir, "HU-6104", { provider: "agy", model: CLAUDE }, logger);
    recordCoderRun(dir, "HU-6104", { provider: "agy", model: CLAUDE }, logger);
    recordCoderRun(dir, "HU-6104", { provider: "agy" }, logger);
    recordCoderRun(dir, "HU-6104", { provider: "claude", model: "claude-opus-5-5" }, logger);

    expect(readCoderRuns(dir, "HU-6104", logger)).toEqual([{ provider: "agy", model: CLAUDE }, { provider: "agy", model: null }, { provider: "claude", model: "claude-opus-5-5" }]);
  });

  it.each([
    ["corrupt json", "{not-json"],
    ["non-list json", JSON.stringify({ provider: "agy", model: CLAUDE })],
  ])("reads %s as an empty list with a warning", (_label, raw) => {
    const file = path.join(dir, ".karajan", "traces", "coder-runs", "HU-6104.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw);
    const logger = createNoopLoggerWithContext();

    expect(readCoderRuns(dir, "HU-6104", logger)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each(["../escape", "bad/id", ""])("treats non-card id %j as empty and writes nothing outside coder-runs", (badId) => {
    const logger = createNoopLoggerWithContext();
    recordCoderRun(dir, badId, { provider: "agy", model: CLAUDE }, logger);

    expect(readCoderRuns(dir, badId, logger)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(dir, ".karajan", "traces", "escape.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, ".karajan", "traces", "coder-runs"))).toBe(false);
  });
});

describe("kj code --card coder-run recording (HU-6104)", () => {
  it.each([
    ["local success", { huId: "HU-6104", external: false }, true, [{ provider: "agy", model: CLAUDE }]],
    ["local failure", { huId: "HU-6104", external: false }, false, []],
    ["external card", { huId: "EXT-6104", external: true }, true, []],
  ])("handles %s", async (_label, cardMeta, ok, expected) => {
    initRepo();
    const logger = createNoopLoggerWithContext();
    resolveCardContext.mockResolvedValue({ title: "t", section: "s", acceptanceTests: null, tier: null, coderModel: null, ...cardMeta });
    createAgent.mockReturnValue({ runTask: vi.fn(async () => (ok ? { ok: true, output: "MARKER_DONE_HU6104", exitCode: 0 } : { ok: false, error: "MARKER_FAIL_HU6104", exitCode: 1 })) });
    const run = codeCommand({ task: "t", config: { projectDir: dir, roles: { coder: { provider: "agy", model: CLAUDE } }, development: { methodology: "tdd" }, link: { session_count: false } }, logger, flags: { card: cardMeta.huId } });
    if (ok) await run;
    else await expect(run).rejects.toThrow(/MARKER_FAIL_HU6104/);

    expect(readCoderRuns(dir, cardMeta.huId, logger)).toEqual(expected);
  });
});

describe("cross-AI review with recorded coder runs (HU-6104)", () => {
  it("rejects agy on claude as independent when coder agy ran on claude, and reviews on agy default", async () => {
    const seen = [];
    const logger = createNoopLoggerWithContext();
    const config = { roles: { coder: { provider: "agy" }, reviewer: { provider: "agy", model: CLAUDE } }, reviewer_options: { model: CLAUDE } };
    const coders = [{ provider: "agy", model: CLAUDE }];

    const picked = await pickCrossReviewer({ config, hostAgent: "codex", logger, detectAgents: NO_OPENCODE, coders });
    const record = await runOneShotReview({ diff: DIFF, task: "review", config, logger, projectDir: dir, hostAgent: "codex", coders, persist: false, detectAgents: NO_OPENCODE,
      createAgentFn: (who, cfg) => { seen.push(modelPins(who, cfg)); return { reviewTask: vi.fn(async () => ({ ok: true, output: APPROVED })) }; },
    });

    expect(picked).toBe("agy");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("agy on its default model"));
    expect(record.reviewer).toBe("agy");
    expect(record).not.toHaveProperty("same_ai");
    expect(seen).toEqual([{ who: "agy", role: null, legacy: null, resolved: null }]);
  });

  it.each(["claude", "agy"])("treats %s reviewer (no model) as an author when runs include claude and agy default", async (reviewer) => {
    const config = { roles: { coder: { provider: "agy" }, reviewer: { provider: reviewer } } };
    const coders = [{ provider: "agy", model: CLAUDE }, { provider: "agy", model: null }];

    const picked = await pickCrossReviewer({ config, hostAgent: "codex", logger: createNoopLoggerWithContext(), detectAgents: ALL_UP, coders });
    const noneLeft = await pickCrossReviewer({ config, hostAgent: "codex", logger: createNoopLoggerWithContext(), detectAgents: NO_OPENCODE, coders });

    expect(picked).toBe("opencode");
    expect(noneLeft).toBeNull();
  });

  it.each([[], null])("falls back to the declared coder when coders is %j", async (coders) => {
    const config = { roles: { coder: { provider: "agy", model: CLAUDE }, reviewer: { provider: "claude" } } };
    const picked = await pickCrossReviewer({ config, hostAgent: "codex", logger: createNoopLoggerWithContext(), detectAgents: NO_OPENCODE, coders });

    expect(picked).toBe("agy");
  });
});

describe("verifier and --reviewers drop legacy reviewer_options.model (HU-6104)", () => {
  const finding = { file: "x.js", line: 2, severity: "high", category: "correctness", description: "d", suggested_fix: null };

  it("verifyFindings creates agy verifier with no reviewer model when reviewer_options.model is claude-*", async () => {
    const seen = [];
    const config = { roles: { reviewer: { provider: "claude", model: CLAUDE } }, reviewer_options: { model: CLAUDE } };
    await verifyFindings({ findings: [finding], diff: DIFF, verifier: "agy", model: null, config, logger: createNoopLoggerWithContext(),
      createAgentFn: (who, cfg) => { seen.push(modelPins(who, cfg)); return { reviewTask: vi.fn(async () => ({ ok: true, output: "[]" })) }; },
    });

    expect(seen).toEqual([{ who: "agy", role: null, legacy: null, resolved: null }]);
  });

  it("thirdPartyReviewCommand --reviewers drops reviewer_options.model for each reviewer and verifier", async () => {
    const seenRun = [];
    const seenVerify = [];
    const config = { projectDir: dir, roles: { reviewer: { provider: "claude", model: CLAUDE } }, reviewer_options: { model: CLAUDE } };
    const code = await thirdPartyReviewCommand({
      flags: { range: "main...pr", reviewers: "agy,codex" },
      config,
      out: { write: () => {} },
      err: { write: () => {} },
      review: (args) => thirdPartyReview({
        ...args,
        gitDiff: async () => DIFF, requirements: async () => [], security: async () => [], sonar: async () => ({ id: "sonar", ok: true }), hasStore: () => true,
        run: async ({ reviewerOverride, config: cfg }) => {
          seenRun.push(modelPins(reviewerOverride, cfg));
          return { verdict: "rejected", reviewer: reviewerOverride, summary: "s", issues: [finding], suggestions: [] };
        },
        verify: (vArgs) => verifyFindings({
          ...vArgs,
          createAgentFn: (who, cfg) => {
            seenVerify.push(modelPins(who, cfg));
            return { reviewTask: vi.fn(async () => ({ ok: true, output: "[]" })) };
          },
        }),
      }),
    });

    expect(code).toBe(0);
    expect(seenRun).toEqual([{ who: "agy", role: null, legacy: null, resolved: null }, { who: "codex", role: null, legacy: null, resolved: null }]);
    expect(seenVerify).toEqual([{ who: "codex", role: null, legacy: null, resolved: null }, { who: "agy", role: null, legacy: null, resolved: null }]);
  });
});

describe("recordedCoderChain (HU-6104)", () => {
  it("returns the agent and fallback untouched when cardId is missing", () => {
    const agent = { provider: "agy", model: CLAUDE, runTask: vi.fn() };
    const fallback = { agent: { provider: "claude", model: null, runTask: vi.fn() }, fallback: null };
    const chain = recordedCoderChain({ projectDir: dir, cardId: null, agent, fallback, logger: createNoopLoggerWithContext() });

    expect(chain.agent).toBe(agent);
    expect(chain.fallback).toBe(fallback);
  });

  it("keeps a failed run that wrote to the tree and forgets one that changed nothing, across primary and fallback", async () => {
    initRepo();
    const logger = createNoopLoggerWithContext();
    const chain = recordedCoderChain({
      projectDir: dir,
      cardId: "HU-6104",
      logger,
      agent: {
        provider: "agy",
        model: "haiku",
        runTask: vi.fn(async () => {
          fs.writeFileSync(path.join(dir, "app.js"), "export const v = 'MARKER_DIRTY_HU6104';\n");
          return { ok: false, error: "MARKER_FAIL_PRIMARY_HU6104" };
        }),
      },
      fallback: {
        agent: { provider: "claude", model: CLAUDE, runTask: vi.fn(async () => ({ ok: false, error: "MARKER_FAIL_BACKUP_HU6104" })) },
        fallback: {
          agent: { provider: "codex", model: "gpt-5", runTask: vi.fn(async () => ({ ok: true, output: "MARKER_OK_BACKUP_HU6104" })) },
          fallback: null,
        },
      },
    });

    const first = await chain.agent.runTask({ prompt: "t" });
    const second = await chain.fallback.agent.runTask({ prompt: "t" });
    const third = await chain.fallback.fallback.agent.runTask({ prompt: "t" });

    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    expect(third.ok).toBe(true);
    expect(readCoderRuns(dir, "HU-6104", logger)).toEqual([
      { provider: "agy", model: null },
      { provider: "codex", model: "gpt-5" },
    ]);
  });

  it.each([
    ["no git repository", () => {}, () => {}],
    ["unborn HEAD", () => execFileSync("git", ["init", "-q"], { cwd: dir }), () => {}],
    ["post-run git inspection failure", () => initRepo(), () => fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true })],
  ])("keeps a failed run and warns when git cannot inspect the tree (%s)", async (_label, setup, mutate) => {
    setup();
    const logger = createNoopLoggerWithContext();
    const chain = recordedCoderChain({
      projectDir: dir,
      cardId: "HU-6104",
      logger,
      agent: {
        provider: "agy",
        model: CLAUDE,
        runTask: vi.fn(async () => {
          mutate();
          return { ok: false, error: "MARKER_NOGIT_HU6104" };
        }),
      },
      fallback: null,
    });

    const result = await chain.agent.runTask({ prompt: "t" });

    expect(result.ok).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("git cannot tell whether it changed the tree"));
    expect(readCoderRuns(dir, "HU-6104", logger)).toEqual([{ provider: "agy", model: CLAUDE }]);
  });
});
