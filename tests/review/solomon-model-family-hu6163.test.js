// HU-6163 (part 1): Solomon compares effectiveFamily(provider, model) in pickThirdParty, pickArbiter and solomonBackups.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { createAgent } from "../../src/agents/index.js";
import { arbitrateTestDispute, pickThirdParty, runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { pickedLast, solomonBackups } from "../../src/review/solomon-backups.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const DIFF = "diff --git a/x.js b/x.js\n+const MARKER_HU6163 = 1;\n";
const CLAUDE_PIN = "claude-sonnet-5-5";
const RULING = JSON.stringify({ ruling: "approve", reasoning: "MARKER_HU6163_OK" });
const QUOTA = { ok: false, error: "429 rate limit exceeded" };
const ISSUE = { id: "C1", severity: "medium", category: "style", description: "MARKER_ISSUE_HU6163" };
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));

let dir, karajanHome;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-fam-")));
  karajanHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-home-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

async function runCase({ hostAgent = "claude", reviewer = "codex", config, installed, answerFor, testDispute = false, disputeBy = config?.roles?.coder?.provider ?? "claude" }) {
  const logger = createNoopLogger();
  const models = [];
  const createAgentFn = (who, cfg) => {
    const model = who === "gemini" ? (cfg?.roles?.solomon?.model ?? null) : createAgent(who, cfg).getRoleModel("solomon");
    models.push([who, model]);
    return { reviewTask: vi.fn(async () => (answerFor ? answerFor(who, model) : { ok: true, output: RULING })) };
  };
  if (testDispute) {
    const body = "MARKER_TEST_HU6163\n";
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "tests/feature.test.js"), body);
    fs.mkdirSync(path.join(dir, ".karajan/harness/test-contract"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan/harness/test-contract/HU-6163.json"), JSON.stringify({
      card: "HU-6163", files: [{ path: "tests/feature.test.js", sha256: createHash("sha256").update(body).digest("hex") }],
    }));
    const res = await arbitrateTestDispute({
      config, logger, projectDir: dir, card: { huId: "HU-6163" }, hostAgent, createAgentFn,
      dispute: { target: "tests/feature.test.js", position: "MARKER_POS_HU6163", by: disputeBy },
      detectAgents: agentsUp(...installed),
    });
    return { res, logger, models };
  }
  await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer, issues: [ISSUE] });
  const res = await runSolomonArbitration({
    diff: DIFF, position: "MARKER_POS_HU6163", config, logger, projectDir: dir, hostAgent, createAgentFn,
    detectAgents: agentsUp(...installed),
  });
  return { res, logger, models };
}

describe("Solomon model family comparison (HU-6163)", () => {
  it.each([
    ["prefers another known family when agy shares host's claude family", "claude", "codex", { provider: "agy", model: CLAUDE_PIN }, ["claude", "codex", "agy", "gemini"], false, "gemini"],
    ["prefers codex when reviewer is opencode and agy shares host's claude family", "claude", "opencode", { provider: "agy", model: CLAUDE_PIN }, ["claude", "opencode", "agy", "codex"], false, "codex"],
    ["keeps agy as today when no model is declared", "claude", "codex", { provider: "agy" }, ["claude", "codex", "agy", "gemini"], false, "agy"],
    ["keeps agy when a gemini-* model is declared", "claude", "codex", { provider: "agy", model: "gemini-3-pro" }, ["claude", "codex", "agy", "gemini"], false, "agy"],
    ["keeps agy without mark when its claude-* pin is dead", "claude", "codex", { provider: "agy", model: CLAUDE_PIN }, ["claude", "codex", "agy", "gemini"], true, "agy"],
  ])("%s", async (_label, hostAgent, reviewer, solomon, installed, dead, expected) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const config = { roles: { coder: { provider: hostAgent }, reviewer: { provider: reviewer }, solomon } };
    const picked = await pickThirdParty({ config, hostAgent, reviewers: [reviewer], detectAgents: agentsUp(...installed) });
    const { res, logger } = await runCase({ hostAgent, reviewer, config, installed });
    expect(picked).toBe(expected);
    expect(res.solomon).toBe(expected);
    expect(res).not.toHaveProperty("same_ai");
    expect(res.record.arbitration).not.toHaveProperty("same_ai");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("judges a loop reviewer by the model its verdict recorded rather than roles.reviewer.model", async () => {
    const config = {
      roles: {
        coder: { provider: "codex" },
        reviewer: { provider: "agy", model: "gemini-3-pro" },
        solomon: { provider: "claude" },
      },
    };
    await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "agy", model: CLAUDE_PIN, issues: [ISSUE] });
    const loggerAgy = createNoopLogger();
    const preferred = await runSolomonArbitration({
      diff: DIFF,
      position: "MARKER_POS_HU6163",
      config,
      logger: loggerAgy,
      projectDir: dir,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: RULING })) }),
      detectAgents: agentsUp("codex", "agy", "claude"),
    });
    expect(preferred.solomon).toBe("agy");
    expect(preferred).not.toHaveProperty("same_ai");

    await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "agy", model: CLAUDE_PIN, issues: [ISSUE] });
    const loggerClaude = createNoopLogger();
    const marked = await runSolomonArbitration({
      diff: DIFF,
      position: "MARKER_POS_HU6163",
      config,
      logger: loggerClaude,
      projectDir: dir,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: RULING })) }),
      detectAgents: agentsUp("codex", "claude"),
    });
    expect(marked.solomon).toBe("claude");
    expect(marked.same_ai).toMatch(/claude.*reviewer/i);
    expect(loggerClaude.warn).toHaveBeenCalled();
  });

  it.each([
    ["host", "claude", "codex", /claude.*(?:host|brain)/i],
    ["a reviewer of the loop", "codex", "claude", /claude.*reviewer/i],
  ])("still arbitrates with agy on claude-* when no third family or backup exists, warning and marking %s", async (_who, hostAgent, reviewer, pattern) => {
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: reviewer }, solomon: { provider: "agy", model: CLAUDE_PIN } } };
    const { res, logger } = await runCase({ hostAgent, reviewer, config, installed: ["claude", "codex", "agy"] });
    expect(res.ruling).toBe("approve");
    expect(res.solomon).toBe("agy");
    expect(res.same_ai).toMatch(pattern);
    expect(res.record.arbitration.same_ai).toMatch(pattern);
    expect(logger.warn).toHaveBeenCalled();
  });

  it.each([
    ["two known different families on agy", "agy", "gemini-3-pro", CLAUDE_PIN, ["codex", "agy"], "agy", false],
    ["unknown reviewer model with claude solomon on agy", "agy", "nebula-9", CLAUDE_PIN, ["codex", "agy"], null, true],
    ["gemini reviewer with unknown solomon model on agy", "agy", "gemini-3-pro", "nebula-9", ["codex", "agy"], null, true],
    ["opencode with unknown families on both sides", "opencode", null, null, ["codex", "opencode"], null, true],
  ])("treats %s as %s", async (_label, cli, revModel, solModel, installed, expectedPick, shouldReject) => {
    const config = {
      roles: {
        coder: { provider: "codex" },
        reviewer: { provider: cli, ...(revModel ? { model: revModel } : {}) },
        solomon: { provider: cli, ...(solModel ? { model: solModel } : {}) },
      },
    };
    const picked = await pickThirdParty({ config, hostAgent: "codex", reviewers: [cli], detectAgents: agentsUp(...installed) });
    expect(picked).toBe(expectedPick);
    if (shouldReject) {
      await expect(runCase({ hostAgent: "codex", reviewer: cli, config, installed })).rejects.toThrow(/third AI/i);
    } else {
      const { res, logger } = await runCase({ hostAgent: "codex", reviewer: cli, config, installed });
      expect(res.solomon).toBe(cli);
      expect(res).not.toHaveProperty("same_ai");
      expect(res.record.arbitration).not.toHaveProperty("same_ai");
      expect(logger.warn).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["codex", "gpt-5.4"],
    ["claude", "claude-opus-5-5"],
  ])("never runs a substitute arbiter on the declared %s model (%s)", async (declared, model) => {
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: declared, model } } };
    const { res, models } = await runCase({ hostAgent: "claude", reviewer: "codex", config, installed: ["claude", "codex", "agy"] });
    expect(res.solomon).toBe("agy");
    expect(models).toEqual([["agy", null]]);
  });

  it.each([
    ["alive claude-* pin", false, ["gemini", "agy"], /claude.*(?:host|brain)/i],
    ["dead claude-* pin", true, ["agy", "gemini"], null],
  ])("judges a declared solomon backup by what it runs (%s)", (_label, dead, order, markPattern) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const logger = createNoopLogger();
    const config = { roles: { solomon: { provider: "opencode", fallback: { provider: "agy", model: CLAUDE_PIN, fallback: { provider: "gemini" } } } } };
    const out = [...solomonBackups(config, { hostAgent: "claude", reviewers: ["codex"], logger })];
    expect(out.map((b) => b.provider)).toEqual(order);
    const agyEntry = out.find((b) => b.provider === "agy");
    if (markPattern) {
      expect(agyEntry.sameAi).toMatch(markPattern);
      expect(logger.warn).toHaveBeenCalled();
    } else {
      expect(agyEntry).not.toHaveProperty("sameAi");
      expect(logger.warn).not.toHaveBeenCalled();
    }
  });

  it("marks the ruling when a declared agy backup on claude-* runs for a claude host", async () => {
    const config = {
      roles: {
        coder: { provider: "claude" },
        reviewer: { provider: "codex" },
        solomon: { provider: "opencode", fallback: { provider: "agy", model: CLAUDE_PIN } },
      },
    };
    const { res } = await runCase({
      hostAgent: "claude", reviewer: "codex", config, installed: ["claude", "codex", "opencode", "agy"],
      answerFor: (who) => (who === "opencode" ? QUOTA : { ok: true, output: RULING }),
    });
    expect(res.solomon).toBe("agy");
    expect(res.same_ai).toMatch(/claude.*(?:host|brain)/i);
    expect(res.record.arbitration.same_ai).toMatch(/claude.*(?:host|brain)/i);
  });

  it.each([
    [["claude", "codex", "agy"], "agy", /claude/i],
    [["claude", "codex", "agy", "gemini"], "gemini", null],
  ])("applies model-family rules to test disputes (installed: %j → %s)", async (installed, expected, markPattern) => {
    const config = { roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: CLAUDE_PIN } } };
    const { res, logger } = await runCase({ hostAgent: "codex", config, installed, testDispute: true });
    expect(res.solomon).toBe(expected);
    if (markPattern) {
      expect(res.same_ai).toMatch(markPattern);
      expect(logger.warn).toHaveBeenCalled();
    } else {
      expect(res).not.toHaveProperty("same_ai");
      expect(logger.warn).not.toHaveBeenCalled();
    }
  });

  it("judges a test dispute's coder side by the coder model rather than the reviewer model on the same CLI", async () => {
    const cleanConfig = {
      roles: {
        coder: { provider: "agy", model: CLAUDE_PIN },
        reviewer: { provider: "agy", model: "gemini-3-pro" },
        solomon: { provider: "agy", model: "gemini-3-pro" },
      },
    };
    const clean = await runCase({
      hostAgent: "codex",
      config: cleanConfig,
      installed: ["codex", "agy"],
      testDispute: true,
    });
    expect(clean.res.solomon).toBe("agy");
    expect(clean.res).not.toHaveProperty("same_ai");
    expect(clean.logger.warn).not.toHaveBeenCalled();

    const sameFamilyConfig = {
      roles: {
        coder: { provider: "agy", model: CLAUDE_PIN },
        reviewer: { provider: "agy", model: "gemini-3-pro" },
        solomon: { provider: "claude" },
      },
    };
    const preferred = await runCase({
      hostAgent: "codex",
      config: sameFamilyConfig,
      installed: ["codex", "agy", "claude"],
      testDispute: true,
    });
    expect(preferred.res.solomon).toBe("agy");
    expect(preferred.res).not.toHaveProperty("same_ai");
    expect(preferred.logger.warn).not.toHaveBeenCalled();

    const marked = await runCase({
      hostAgent: "codex",
      config: sameFamilyConfig,
      installed: ["codex", "claude"],
      testDispute: true,
    });
    expect(marked.res.solomon).toBe("claude");
    expect(marked.res.same_ai).toMatch(/claude/i);
    expect(marked.logger.warn).toHaveBeenCalled();

    await expect(runCase({
      hostAgent: "codex",
      config: {
        roles: {
          coder: { provider: "codex" },
          reviewer: { provider: "agy", model: "gemini-3-pro" },
          solomon: { provider: "agy", model: CLAUDE_PIN },
        },
      },
      installed: ["codex", "agy"],
      testDispute: true,
      disputeBy: "agy",
    })).rejects.toThrow(/third AI/i);
  });

  it.each([
    ["runs an independent known-family backup first without mark", false, [["agy", "gemini-3-pro"]], null],
    ["falls back to declared agy on claude-* marked when backup is out of quota", true, [["agy", "gemini-3-pro"], ["agy", CLAUDE_PIN]], /claude.*(?:host|brain)/i],
  ])("detected repeating arbiter with known-family backup %s", async (_label, quota, expectedModels, markPattern) => {
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy", model: CLAUDE_PIN, fallback: { provider: "agy", model: "gemini-3-pro" } } } };
    const { res, models } = await runCase({
      hostAgent: "claude", reviewer: "codex", config, installed: ["claude", "codex", "agy"],
      answerFor: (_who, model) => (quota && model === "gemini-3-pro" ? QUOTA : { ok: true, output: RULING }),
    });
    expect(models).toEqual(expectedModels);
    expect(res.solomon).toBe("agy");
    if (markPattern) {
      expect(res.same_ai).toMatch(markPattern);
      expect(res.record.arbitration.same_ai).toMatch(markPattern);
    } else {
      expect(res).not.toHaveProperty("same_ai");
      expect(res.record.arbitration).not.toHaveProperty("same_ai");
    }
  });

  it.each([
    ["keeps declared agy on claude-* first with mark", false, [["agy", CLAUDE_PIN]], "agy", /claude.*(?:host|brain)/i],
    ["falls back to opencode without mark when declared agy is out of quota", true, [["agy", CLAUDE_PIN], ["opencode", null]], "opencode", null],
  ])("detected repeating arbiter with unknown-family backup %s", async (_label, quota, expectedModels, expectedSolomon, markPattern) => {
    const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy", model: CLAUDE_PIN, fallback: { provider: "opencode" } } } };
    const { res, models } = await runCase({
      hostAgent: "claude", reviewer: "codex", config, installed: ["claude", "codex", "agy", "opencode"],
      answerFor: (who) => (quota && who === "agy" ? QUOTA : { ok: true, output: RULING }),
    });
    expect(models).toEqual(expectedModels);
    expect(res.solomon).toBe(expectedSolomon);
    if (markPattern) {
      expect(res.same_ai).toMatch(markPattern);
      expect(res.record.arbitration.same_ai).toMatch(markPattern);
    } else {
      expect(res).not.toHaveProperty("same_ai");
      expect(res.record.arbitration).not.toHaveProperty("same_ai");
    }
  });

  it.each([
    [true, { provider: "opencode", fallback: { provider: "agy", model: "gemini-3-pro", fallback: { provider: "claude" } } }, [["agy", "gemini-3-pro", false], ["agy", CLAUDE_PIN, true], ["opencode", null, false], ["claude", null, true]]],
    [false, { provider: "opencode", fallback: { provider: "agy", model: "gemini-3-pro", fallback: { provider: "claude" } } }, [["opencode", null, false], ["agy", "gemini-3-pro", false], ["agy", CLAUDE_PIN, true], ["claude", null, true]]],
    [true, { provider: "opencode" }, [["agy", CLAUDE_PIN, true], ["opencode", null, false]]],
  ])("pickedLast orders backups around picked (declared=%s)", (declared, fallback, expected) => {
    const config = { roles: { solomon: { provider: "agy", model: CLAUDE_PIN, fallback } } };
    const picked = { provider: "agy", model: CLAUDE_PIN, config, sameAi: "agy is also the claude family" };
    const backups = solomonBackups(config, { hostAgent: "claude", reviewers: ["codex"], logger: createNoopLogger() });
    expect([...pickedLast(picked, backups, { config, declared })].map((l) => [l.provider, l.model ?? null, Boolean(l.sameAi)])).toEqual(expected);
  });
});
