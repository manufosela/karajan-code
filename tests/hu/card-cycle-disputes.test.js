// HU-5923 (ADR 0090): dispute parsing, pendingDispute and rulingNote for card-cycle steps.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { DISPUTE_RULE, disputeIn, rulingNote } from "../../src/hu/card-cycle-steps.js";
import { pendingDispute } from "../../src/hu/card-cycle-rulings.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({
  ...(await orig()),
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true })),
}));

const [{ createAgent }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/code.js"),
]);

const [CARD_ID, BRANCH, TEST, SRC] = ["HU-5923", "feat/HU-5923-card-cycle", "tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";

let dir, plansDir, cwd0, exit0, plans0, logger;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const mkTmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const cfg = (rolesOverride = {}) => ({
  projectDir: dir, coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  roles: {
    coder: { provider: "claude", model: "claude-sonnet-4-6" },
    reviewer: { provider: "codex", model: "gpt-5.3-codex" },
    solomon: { provider: "gemini", model: "gemini-3-pro" },
    ...rolesOverride,
  },
});
const writeContract = (body = TEST_V1, red = "verified") => {
  put(TEST, body);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
    card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
    files: [{ path: TEST, sha256: sha(body) }], red, at: "2026-12-20T00:00:00.000Z",
  }));
};
const mkLaunch = () => vi.fn(async () => ({ ok: true }));

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-disputes-"), mkTmp("kj-disputes-plans-")];
  process.env.KJ_PLANS_DIR = plansDir;
  logger = createNoopLoggerWithContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SRC, "export const MARKER_VAL = 'BASE';\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  process.chdir(dir);
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_ROUTE_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("dispute parsing, pending dispute and ruling note", () => {
  it("disputeIn returns null for non-JSON, unknown side or empty position, and parses valid disputes", () => {
    expect(disputeIn("plain text with no json")).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "solomon", position: "MARKER_BAD_SIDE" } }))).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "tester", target: TEST, position: "   " } }))).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "tester", target: ` ${TEST} `, position: " MARKER_TEST_POS " } }))).toEqual({ against: "tester", target: TEST, position: "MARKER_TEST_POS" });
    expect(disputeIn(JSON.stringify({ dispute: { against: "reviewer", finding: " R-1 ", position: "MARKER_REV_POS" } }))).toEqual({ against: "reviewer", finding: "R-1", position: "MARKER_REV_POS" });
    expect(DISPUTE_RULE).toMatch(/never edit/i);
    expect(DISPUTE_RULE).toContain('"dispute"');
  });

  it("disputeIn rejects a reviewer dispute with no finding and a tester dispute with no target, and kj code stops as anomaly", async () => {
    expect(disputeIn(JSON.stringify({ dispute: { against: "reviewer", position: "MARKER_NO_FINDING" } }))).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "reviewer", finding: "   ", position: "MARKER_BLANK_FINDING" } }))).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "tester", position: "MARKER_NO_TARGET" } }))).toBeNull();
    expect(disputeIn(JSON.stringify({ dispute: { against: "tester", target: "   ", position: "MARKER_BLANK_TARGET" } }))).toBeNull();
    writeContract();
    const runCodeWith = async (dispute) => {
      createAgent.mockImplementation(() => ({
        runTask: vi.fn(async () => ({ ok: true, exitCode: 0, provider: "claude", output: JSON.stringify({ dispute }) })),
      }));
      const launch = mkLaunch();
      const res = await codeCommand({ task: null, config: cfg(), logger, flags: { card: CARD_ID, cycle: true }, deps: { launch } });
      return { res, launch };
    };
    const noFinding = await runCodeWith({ against: "reviewer", position: "MARKER_REV_NO_FINDING" });
    const blankTarget = await runCodeWith({ against: "tester", target: "  ", position: "MARKER_TEST_BLANK_TARGET" });
    expect(noFinding.launch).not.toHaveBeenCalled();
    expect(noFinding.res.cycle).toMatchObject({ next: null, stop: "anomaly" });
    expect(blankTarget.launch).not.toHaveBeenCalled();
    expect(blankTarget.res.cycle).toMatchObject({ next: null, stop: "anomaly" });
  });

  it("reads pendingDispute and rulingNote from the card's last event", () => {
    const open = [{ dispute: { against: "tester", target: TEST, position: "MARKER_OPEN" } }];
    const closed = [{ dispute: { against: "tester", target: TEST, position: "MARKER_CLOSED" }, stop: "human" }];
    expect(pendingDispute(open)).toEqual({ against: "tester", target: TEST, position: "MARKER_OPEN" });
    expect(pendingDispute(closed)).toBeNull();
    expect(rulingNote(dir, CARD_ID)).toBeNull();
    appendCardEvent(dir, CARD_ID, { command: "kj solomon --cycle", outcome: "ruling approve", testRuling: { target: TEST, outcome: "MARKER_OUTCOME", reasoning: "MARKER_REASON" } });
    const note = rulingNote(dir, CARD_ID);
    expect(note).toContain(TEST);
    expect(note).toContain("MARKER_OUTCOME");
    expect(note).toContain("MARKER_REASON");
  });
});
