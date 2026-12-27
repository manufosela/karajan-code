// HU-6163 (codex on #6178): a dispute carries the model the disputing side ran, and Solomon judges it by that model.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { cycleCode } from "../../src/hu/card-cycle-steps.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { arbitrateTestDispute } from "../../src/review/solomon-arbitration.js";
import { createNoopLogger } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const [CARD_ID, BRANCH, TEST] = ["HU-6163", "feat/HU-6163-dispute-model", "tests/feature.test.js"];
const [CLAUDE_PIN, GEMINI_PIN] = ["claude-sonnet-5-5", "gemini-3-pro"];
const RULING = JSON.stringify({ ruling: "approve", reasoning: "MARKER_HU6163_RULING" });
const TEST_BODY = "MARKER_TEST_HU6163\n";
const DISPUTE_OUT = JSON.stringify({ dispute: { against: "tester", target: TEST, position: "MARKER_DISPUTE_POS" } });
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));

let dir, plansDir, karajanHome, exit0;
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

beforeEach(async () => {
  exit0 = process.exitCode;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-disp-model-")));
  plansDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-disp-plans-")));
  karajanHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-disp-home-")));
  vi.stubEnv("KJ_PLANS_DIR", plansDir);
  vi.stubEnv("KARAJAN_HOME", karajanHome);
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put(TEST, TEST_BODY);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
  await savePlan(dir, { planId: "p-6163", version: 2, hus: [{ id: "hu_6163", short_id: CARD_ID, title: "MARKER_CARD", status: "running" }] });
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    files: [{ path: TEST, sha256: createHash("sha256").update(TEST_BODY).digest("hex") }],
  }));
});

afterEach(() => {
  process.exitCode = exit0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(plansDir, { recursive: true, force: true });
  fs.rmSync(karajanHome, { recursive: true, force: true });
});

async function runDispute(disputeModel) {
  const config = { roles: { coder: { provider: "agy", model: CLAUDE_PIN }, solomon: { provider: "agy", model: GEMINI_PIN } } };
  const logger = createNoopLogger();
  const models = [];
  const createAgentFn = (who, cfg) => {
    models.push([who, createAgent(who, cfg).getRoleModel("solomon")]);
    return { reviewTask: vi.fn(async () => ({ ok: true, output: RULING })) };
  };
  const dispute = {
    target: TEST,
    position: "MARKER_DISPUTE_POS",
    by: "agy",
    ...(disputeModel === undefined ? {} : { model: disputeModel }),
  };
  const res = await arbitrateTestDispute({
    config,
    logger,
    projectDir: dir,
    card: { huId: CARD_ID },
    dispute,
    hostAgent: "codex",
    createAgentFn,
    detectAgents: agentsUp("codex", "agy", "opencode"),
  });
  return { res, logger, models };
}

describe("dispute model recorded by cycleCode and judged by arbitrateTestDispute (HU-6163)", () => {
  it("records by and ranModel on the card event when ranModel is returned, and omits model when absent", async () => {
    const config = { projectDir: dir, roles: { coder: { provider: "agy", model: CLAUDE_PIN }, solomon: { provider: "agy", model: GEMINI_PIN } } };
    const launch = vi.fn(async () => ({ ok: true }));

    await cycleCode({ config, flags: { card: CARD_ID, cycle: true }, deps: { launch }, run: async () => ({ ok: true, output: DISPUTE_OUT, ranBy: "agy", ranModel: GEMINI_PIN }) });
    const withModel = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute)?.dispute;

    await cycleCode({ config, flags: { card: CARD_ID, cycle: true }, deps: { launch }, run: async () => ({ ok: true, output: DISPUTE_OUT, ranBy: "agy" }) });
    const withoutModel = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute)?.dispute;

    expect(withModel).toEqual({ against: "tester", target: TEST, position: "MARKER_DISPUTE_POS", by: "agy", model: GEMINI_PIN });
    expect(withoutModel).toEqual({ against: "tester", target: TEST, position: "MARKER_DISPUTE_POS", by: "agy" });
    expect(withoutModel).not.toHaveProperty("model");
  });

  it("bars agy from arbitrating as an independent AI when an agy coder's dispute carries its fallback model", async () => {
    const { res, logger, models } = await runDispute(GEMINI_PIN);
    expect(res.ruling).toBe("approve");
    expect(res.solomon).toBe("opencode");
    expect(models).toEqual([["opencode", null]]);
    expect(res).not.toHaveProperty("same_ai");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["the coder's own model", CLAUDE_PIN],
    ["no model", undefined],
  ])("lets agy on gemini arbitrate unmarked when the dispute carries %s", async (_label, disputeModel) => {
    const { res, logger, models } = await runDispute(disputeModel);
    expect(res.ruling).toBe("approve");
    expect(res.solomon).toBe("agy");
    expect(models).toEqual([["agy", GEMINI_PIN]]);
    expect(res).not.toHaveProperty("same_ai");
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
