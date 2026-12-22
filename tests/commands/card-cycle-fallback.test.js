// HU-5923 (ADR 0090): card-cycle fallback provenance — hop events record the backup agent and model that actually worked.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { readCardEvents } from "../../src/hu/card-events.js";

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

const [{ createAgent }, { testAuthorCommand }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/commands/test-author.js"),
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
const redRunner = () => vi.fn(({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, TEST), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
  return { exitCode: 1, output: "" };
});
const testerDeps = (createAgentFn, launch = mkLaunch()) => ({
  assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  takeCard: vi.fn(), createAgent: createAgentFn, runTestFiles: redRunner(), launch,
});

beforeEach(async () => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  [dir, plansDir] = [mkTmp("kj-fallback-"), mkTmp("kj-fallback-plans-")];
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
  await savePlan(dir, { planId: "p-5923", version: 2, hus: [{ id: "hu_5923", short_id: CARD_ID, title: "MARKER_FALLBACK_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
});

afterEach(() => {
  process.chdir(cwd0); process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(plansDir, { recursive: true, force: true });
});

describe("hop events name the fallback agent and model that actually worked", () => {
  it("records the coder fallback agent and not the declared coder model when the declared coder fails", async () => {
    writeContract();
    const config = cfg({ coder: { provider: "claude", model: "claude-sonnet-4-6", fallback: { provider: "codex", model: "gpt-5.3-codex" } } });
    createAgent.mockImplementation((provider) => ({
      runTask: vi.fn(async () => {
        if (provider === "claude") return { ok: false, exitCode: 1, error: "usage limit reached; retry after 7200 seconds" };
        put(SRC, "export const MARKER_VAL = 'FALLBACK_CODED';\n");
        return { ok: true, exitCode: 0, output: "done", provider: "codex" };
      }),
    }));
    await codeCommand({ task: null, config, logger, flags: { card: CARD_ID, cycle: true }, deps: { launch: mkLaunch() } });
    const hop = readCardEvents(dir, CARD_ID).at(-1);
    expect(hop.agent).toBe("codex");
    expect(hop.model).not.toBe("claude-sonnet-4-6");
  });

  it("records the tester fallback agent and not the declared tester model when the declared tester fails", async () => {
    const config = cfg({ tester: { provider: "gemini", model: "gemini-3-pro", fallback: { provider: "codex" } } });
    const fakeAgent = vi.fn((provider) => ({
      runTask: vi.fn(async () => {
        if (provider === "gemini") return { ok: false, exitCode: 1, error: "usage limit reached" };
        put(TEST, TEST_V1);
        return { ok: true, exitCode: 0, output: "done", provider: "codex" };
      }),
    }));
    await testAuthorCommand({ config, logger, flags: { card: CARD_ID, cycle: true }, deps: testerDeps(fakeAgent) });
    const hop = readCardEvents(dir, CARD_ID).at(-1);
    expect(hop.agent).toBe("codex");
    expect(hop.model).not.toBe("gemini-3-pro");
  });
});
