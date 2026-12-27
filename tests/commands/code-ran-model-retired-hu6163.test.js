// HU-6163 (codex on #6178): a retired pin in dead-models.js is dropped before the coder runs, so kj code records
// null (its default) on the hop and dispute, never letting Solomon treat the coder's default as another family.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));

const [{ createAgent }, { recordDeadModel }, { codeCommand }, { readCardEvents }, { savePlan }, { arbitrateTestDispute }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/agents/dead-models.js"),
  import("../../src/commands/code.js"),
  import("../../src/hu/card-events.js"),
  import("../../src/plan/plan-store.js"),
  import("../../src/review/solomon-arbitration.js"),
]);

const [CARD_ID, BRANCH, TEST] = ["HU-6163", "feat/HU-6163-retired-pin", "tests/feature.test.js"];
const [CLAUDE_PIN, GEMINI_PIN] = ["claude-sonnet-5-5", "gemini-3-pro"];
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED_HU6163', () => { expect(false).toBe(true); });\n";
const DISPUTE_OUT = JSON.stringify({ dispute: { against: "tester", target: TEST, position: "MARKER_DISPUTE_POS" } });
const RULING = JSON.stringify({ ruling: "approve", reasoning: "MARKER_HU6163_RULING" });
const agentsUp = (...names) => async () => names.map((name) => ({ name, available: true }));

let dir, plansDir, karajanHome, exit0;
const sha = (body) => createHash("sha256").update(body).digest("hex");
const mkTmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = () => ({
  projectDir: dir,
  coder: "agy",
  development: { methodology: "tdd" },
  link: { session_count: false },
  roles: { coder: { provider: "agy", model: CLAUDE_PIN }, solomon: { provider: "agy", model: GEMINI_PIN } },
});
const runCycleCode = (onRun = () => {}) => {
  createAgent.mockReturnValue({
    runTask: vi.fn(async () => {
      onRun();
      return { ok: true, output: DISPUTE_OUT, exitCode: 0 };
    }),
  });
  return codeCommand({
    task: null,
    config: cfg(),
    logger: createNoopLoggerWithContext(),
    flags: { card: CARD_ID, cycle: true },
    deps: { launch: vi.fn(async () => ({ ok: true })) },
  });
};

beforeEach(async () => {
  vi.clearAllMocks();
  exit0 = process.exitCode;
  dir = mkTmp("kj-retired-pin-");
  plansDir = mkTmp("kj-retired-plans-");
  karajanHome = mkTmp("kj-retired-home-");
  vi.stubEnv("KJ_PLANS_DIR", plansDir);
  vi.stubEnv("KARAJAN_HOME", karajanHome);
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put(TEST, TEST_BODY);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
  await savePlan(dir, { planId: "p-6163", version: 2, hus: [{ id: "hu_6163", short_id: CARD_ID, title: "MARKER_CARD", status: "running" }] });
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID,
    red: "verified",
    files: [{ path: TEST, sha256: sha(TEST_BODY) }],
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

describe("kj code --cycle when the coder's pinned model is retired (HU-6163)", () => {
  it("records null on the hop and dispute when the pin was already recorded as dead", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });

    await runCycleCode();
    const event = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute);

    expect(event.agent).toBe("agy");
    expect(event.model).toBeNull();
    expect(event.dispute).toEqual({ against: "tester", target: TEST, position: "MARKER_DISPUTE_POS", by: "agy", model: null });
  });

  it("bars agy from arbitrating that dispute as an independent AI when Solomon is agy on gemini-3-pro", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });

    await runCycleCode();
    const dispute = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute).dispute;
    const ruling = await arbitrateTestDispute({
      config: cfg(),
      logger: createNoopLoggerWithContext(),
      projectDir: dir,
      card: { huId: CARD_ID },
      dispute,
      hostAgent: "codex",
      createAgentFn: () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: RULING })) }),
      detectAgents: agentsUp("codex", "agy", "opencode"),
    });

    expect(ruling.ruling).toBe("approve");
    expect(ruling.solomon).toBe("opencode");
    expect(ruling).not.toHaveProperty("same_ai");
  });

  it("keeps the pinned model on the hop and dispute when the pin is alive", async () => {
    await runCycleCode();
    const event = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute);

    expect(event.model).toBe(CLAUDE_PIN);
    expect(event.dispute).toEqual({ against: "tester", target: TEST, position: "MARKER_DISPUTE_POS", by: "agy", model: CLAUDE_PIN });
  });

  it("keeps the pinned model when the pin is recorded dead while the coder is running", async () => {
    await runCycleCode(() => {
      recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    });
    const event = readCardEvents(dir, CARD_ID).findLast((e) => e.dispute);

    expect(event.model).toBe(CLAUDE_PIN);
    expect(event.dispute).toEqual({ against: "tester", target: TEST, position: "MARKER_DISPUTE_POS", by: "agy", model: CLAUDE_PIN });
  });
});
