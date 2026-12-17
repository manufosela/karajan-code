// HU-5805: kj tournament --design --card compares two independent design proposals against the card's contract before anything is implemented (opt-in pilot).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", async (o) => ({ ...(await o()), createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", async (o) => ({ ...(await o()), assertAgentsAvailable: vi.fn(async () => {}) }));
vi.mock("../../src/hu/board-lookup.js", async (o) => ({ ...(await o()), findBoardHu: vi.fn() }));
vi.mock("../../src/utils/agent-detect.js", async (o) => ({ ...(await o()), detectHostAgent: vi.fn(() => "claude") }));
vi.mock("../../src/review/reviewer-fallback.js", async (o) => ({ ...(await o()), candidateStatus: vi.fn() }));
vi.mock("../../src/commands/rag.js", async (o) => ({ ...(await o()), ragQueryCommand: vi.fn(async () => [{ content: "MARKER_RAG_NO" }]) }));
vi.mock("../../src/review/solomon-arbitration.js", async (o) => ({ ...(await o()), runSolomonArbitration: vi.fn(async () => { throw new Error("no solomon"); }) }));

const { createAgent } = await import("../../src/agents/index.js");
const { findBoardHu } = await import("../../src/hu/board-lookup.js");
const { detectHostAgent } = await import("../../src/utils/agent-detect.js");
const { candidateStatus } = await import("../../src/review/reviewer-fallback.js");
const { ragQueryCommand } = await import("../../src/commands/rag.js");
const { runSolomonArbitration } = await import("../../src/review/solomon-arbitration.js");
const { registerPipeline } = await import("../../src/cli/register-pipeline.js");
const { tournamentCommand } = await import("../../src/commands/tournament.js");

const PANEL_SIGS = ["- coder: claude (claude-sonnet-4-6)", "- reviewer: codex (gpt-5.4)", "- solomon: agy (gemini-3-pro)"];
let repo, logger;

const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const allLogs = (log) => ["info", "warn", "error", "debug"].flatMap((l) => log[l].mock.calls.flat()).join("\n");

const makeHu = (over = {}) => ({
  id: "HU-7", short_id: "HU-7", title: "MARKER_CARD_TITLE", description: "MARKER_CARD_STATEMENT",
  scope: "MARKER_CARD_CONSTRAINT", constraints: ["MARKER_CARD_CONSTRAINT"], status: "running", tier: "standard",
  acceptance_criteria: ["Given MARKER_CRITERION_1, when run, then pass", "Given MARKER_CRITERION_2, when checked, then hold"], acceptance_tests: [], ...over,
});
const makeConfig = (over = {}) => ({
  projectDir: repo, coder: "claude", reviewer: "codex",
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.4" }, solomon: { provider: "agy", model: "gemini-3-pro" }, ...over.roles }, ...over,
});
const proposalJson = (tag, over = {}) => JSON.stringify({
  approach: `MARKER_PROPOSAL_${tag}_APPROACH`, criteria_coverage: { AC1: `MARKER_${tag}_AC1`, AC2: `MARKER_${tag}_AC2` },
  risks: [`MARKER_${tag}_RISK_1`], complexity: "low", reversibility: "easy", test_plan: `MARKER_${tag}_TEST_PLAN`, open_decisions: [], ...over,
});
const evaluationJson = (over = {}) => JSON.stringify({
  verdict: "A", equivalent: false, tipping_factor: "MARKER_TIPPING_RISK_A",
  criteria_coverage: { A: { AC1: "full", AC2: "full" }, B: { AC1: "full", AC2: "partial" } },
  risks: { A: ["low risk"], B: ["higher risk"] }, complexity: { A: "low", B: "high" }, reversibility: { A: "easy", B: "hard" }, testing: { A: "unit tests", B: "integration tests" }, open_decisions: [], ...over,
});

function writeNotebook(cardId, { signatures = PANEL_SIGS, item = "MARKER_CONTRACT_UC_1" } = {}) {
  const dir = join(repo, ".karajan", "notebooks"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${cardId}.md`), [
    `# Notebook ${cardId}: MARKER_CARD_TITLE`, "", "## Round 1", "", "Agrees: no", "- Use cases: MARKER_DEBATE_ONLY_NOISE", "",
    "## Contract", "", "### Use cases", "", `- ${item}`, "", ...(signatures ? ["## Signatures", "", ...signatures, ""] : []),
  ].join("\n"));
}

function wireAgents(handlers) {
  const calls = [];
  createAgent.mockImplementation((provider) => {
    const run = (method) => vi.fn(async (args) => {
      const call = { provider, method, role: args?.role, prompt: typeof args === "string" ? args : (args?.prompt ?? "") };
      calls.push(call);
      const h = handlers[provider]; if (!h) throw new Error(`unexpected agent call: ${provider}`);
      return typeof h === "function" ? h(call) : h;
    });
    return { reviewTask: run("reviewTask"), runTask: run("runTask") };
  });
  return calls;
}

const designDirs = () => { const root = join(repo, ".kj", "tournaments"); return existsSync(root) ? readdirSync(root).filter((n) => n.startsWith("des-")).sort() : []; };
const readDesign = (dirName) => {
  const file = dirName ? join(repo, ".kj", "tournaments", dirName, "design.json") : null;
  const raw = file && existsSync(file) ? readFileSync(file, "utf8") : "";
  return { raw, json: raw ? JSON.parse(raw) : null, file };
};
const readTreeText = (root) => (existsSync(root) ? readdirSync(root, { withFileTypes: true }).map((e) => (e.isDirectory() ? readTreeText(join(root, e.name)) : readFileSync(join(root, e.name), "utf8"))).join("") : "");
async function runDesign(flags = { design: true, card: "HU-7" }, config = makeConfig()) {
  let result = null, error = null;
  try { result = await tournamentCommand({ task: "", config, logger, flags }); } catch (err) { error = err; }
  const dirs = designDirs(), logs = allLogs(logger);
  return { result, error, dirs, logs, ...readDesign(dirs[0]), failedNonZero: Boolean(error || (process.exitCode ?? 0) !== 0), output: `${error?.message ?? ""}\n${logs}` };
}
const okReply = (output, extra = {}) => ({ ok: true, exitCode: 0, output, ...extra });

beforeEach(() => {
  vi.clearAllMocks(); process.exitCode = undefined;
  repo = mkdtempSync(join(tmpdir(), "kj-tor-design-")); logger = createNoopLoggerWithContext();
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), ".karajan/\n.kj/\n");
  mkdirSync(join(repo, "src"), { recursive: true }); writeFileSync(join(repo, "src", "sentinel.js"), "export const x = 'MARKER_REPO_CODE_NOT_IN_BRIEF';\n");
  git("add", "-A"); git("commit", "-qm", "init");
  findBoardHu.mockResolvedValue(makeHu()); detectHostAgent.mockReturnValue("claude");
  candidateStatus.mockResolvedValue(["claude", "codex", "agy"].map((name) => ({ name, installed: true, authenticated: true })));
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); });

describe("kj tournament --design --card (HU-5805)", () => {
  it("registers --design and --designers on kj tournament while keeping existing options and behaviour untouched", async () => {
    const program = new Command().exitOverride();
    registerPipeline(program, { pkgVersion: "0.0.0-test" });
    const longs = program.commands.find((c) => c.name() === "tournament")?.options.map((o) => o.long) ?? [];
    let seen = null;
    const res = await tournamentCommand({
      task: "build feature", config: makeConfig(), logger, flags: { coders: "claude,codex" },
      runTournamentFn: async (args) => { seen = args; return { id: "tor-1", dir: join(repo, ".kj", "tournaments", "tor-1"), lanes: [{ coder: "claude", status: "completed", suite: { ok: true } }] }; },
    });
    expect(longs).toEqual(expect.arrayContaining(["--design", "--designers", "--card", "--coders", "--score", "--judge", "--crown"]));
    expect(seen).toMatchObject({ task: "build feature", coders: ["claude", "codex"] });
    expect(res.id).toBe("tor-1");
    expect(createAgent).not.toHaveBeenCalled();
    expect(designDirs()).toEqual([]);
  });

  it("runs two read-only designers on the same contract brief, evaluates A/B blindly, records design.json with timing/tokens, implements nothing, and writes each run to a new des-<random> dir", async () => {
    writeNotebook("HU-7");
    const headBefore = git("rev-parse", "HEAD").trim();
    let diskWhileBRunning;
    const calls = wireAgents({
      claude: async () => { await wait(15); return okReply(proposalJson("A"), { tokens_in: 1234, tokens_out: 300, cached_tokens: 100 }); },
      codex: async () => { await wait(35); diskWhileBRunning ??= readTreeText(join(repo, ".kj", "tournaments")); return okReply(proposalJson("B", { complexity: "high", reversibility: "hard" }), { tokens_in: 5678, tokens_out: 200, cached_tokens: 0 }); },
      agy: async () => okReply(evaluationJson()),
    });
    const first = await runDesign();
    const second = await runDesign();
    const [callA, callB, callEval] = ["claude", "codex", "agy"].map((p) => calls.find((c) => c.provider === p));
    expect(first.failedNonZero).toBe(false);
    expect(calls.slice(0, 3).every((c) => c.method === "reviewTask")).toBe(true);
    expect(ragQueryCommand).not.toHaveBeenCalled();
    expect(runSolomonArbitration).not.toHaveBeenCalled();
    expect(callA?.prompt).toBe(callB?.prompt);
    for (const s of ["MARKER_CARD_TITLE", "MARKER_CARD_STATEMENT", "AC1:", "AC2:", "MARKER_CRITERION_1", "MARKER_CRITERION_2", "MARKER_CARD_CONSTRAINT", "MARKER_CONTRACT_UC_1"]) expect(callA?.prompt).toContain(s);
    for (const s of ["MARKER_DEBATE_ONLY_NOISE", "MARKER_REPO_CODE_NOT_IN_BRIEF", "MARKER_PROPOSAL_B_APPROACH"]) expect(callA?.prompt).not.toContain(s);
    expect(callB?.prompt).not.toContain("MARKER_PROPOSAL_A_APPROACH");
    expect(diskWhileBRunning).not.toContain("MARKER_PROPOSAL_A_APPROACH");
    for (const s of ["MARKER_CARD_STATEMENT", "MARKER_CONTRACT_UC_1", "MARKER_PROPOSAL_A_APPROACH", "MARKER_PROPOSAL_B_APPROACH"]) expect(callEval?.prompt).toContain(s);
    for (const r of [/coverage[\s\S]*risk|risk[\s\S]*coverage/i, /complexity/i, /reversibility/i, /test/i]) expect(callEval?.prompt).toMatch(r);
    expect(callEval?.prompt).not.toMatch(/\b(claude|codex|claude-sonnet-4-6|gpt-5\.4)\b|1234|5678/i);
    expect(first.dirs[0]).toMatch(/^des-[a-z0-9-]+$/i);
    expect(first.json).toMatchObject({
      id: first.dirs[0], card: "HU-7", outcome: "decided", labels: { A: "claude", B: "codex" }, choice: { winner: "A", provider: "claude" }, error: null,
      proposals: { A: { approach: "MARKER_PROPOSAL_A_APPROACH" }, B: { approach: "MARKER_PROPOSAL_B_APPROACH" } }, evaluation: { tipping_factor: "MARKER_TIPPING_RISK_A" },
      calls: { A: { tokens: { tokens_in: 1234, tokens_out: 300 } }, B: { tokens: { tokens_in: 5678, tokens_out: 200 } }, evaluator: { tokens: null } },
      totals: { tokens: { tokens_in: 6912, tokens_out: 500 } },
    });
    expect(first.json?.brief).toContain("MARKER_CARD_STATEMENT");
    expect(first.json?.calls?.A?.duration_ms).toBeGreaterThanOrEqual(10);
    expect(first.json?.totals?.duration_ms).toBeGreaterThanOrEqual(first.json?.calls?.A?.duration_ms ?? 1);
    expect(git("rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(repo, ".kj", "worktrees"))).toBe(false);
    expect(second.dirs).toHaveLength(2);
    expect(readFileSync(first.file, "utf8")).toBe(first.raw);
  });

  it("omits an unsigned notebook contract like kj test and kj code, and sets totals.tokens to null when no agent reports tokens", async () => {
    writeNotebook("HU-7", { signatures: PANEL_SIGS.slice(0, 2), item: "MARKER_UNSIGNED_ITEM" });
    const calls = wireAgents({ claude: okReply(proposalJson("A")), codex: okReply(proposalJson("B")), agy: okReply(evaluationJson()) });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(false);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => !c.prompt.includes("MARKER_UNSIGNED_ITEM"))).toBe(true);
    expect(run.json?.brief).not.toContain("MARKER_UNSIGNED_ITEM");
    expect(run.json).toMatchObject({ calls: { A: { tokens: null }, B: { tokens: null }, evaluator: { tokens: null } }, totals: { tokens: null } });
    expect(typeof run.json?.totals?.duration_ms).toBe("number");
  });

  it.each([
    ["missing --card", { design: true }, makeConfig(), /card/i],
    ["single designer", { design: true, card: "HU-7", designers: "claude" }, makeConfig(), /designer|two|2/i],
    ["three designers", { design: true, card: "HU-7", designers: "claude,codex,agy" }, makeConfig(), /designer|two|2/i],
    ["duplicate designers", { design: true, card: "HU-7", designers: "claude,claude" }, makeConfig(), /distinct|duplicate|same/i],
    ["provider:model syntax", { design: true, card: "HU-7", designers: "claude:sonnet,codex" }, makeConfig(), /model|provider/i],
    ["non-read-only designer", { design: true, card: "HU-7", designers: "aider,claude" }, makeConfig(), /read-only|aider/i],
    ["non-read-only default role", { design: true, card: "HU-7" }, makeConfig({ coder: "aider", roles: { coder: { provider: "aider" }, reviewer: { provider: "codex" } } }), /read-only|aider/i],
  ])("refuses invalid input (%s) before any agent call and writes nothing", async (_label, flags, config, expectedErr) => {
    wireAgents({});
    const run = await runDesign(flags, config);
    expect(run.failedNonZero).toBe(true);
    expect(run.output).toMatch(expectedErr);
    expect(createAgent).not.toHaveBeenCalled();
    expect(run.dirs).toEqual([]);
  });

  it("picks the evaluator via pickJudge rules (configured reviewer when clean, else first clean candidate) and refuses before any agent call when none is available", async () => {
    detectHostAgent.mockReturnValue("claude");
    const calls1 = wireAgents({ claude: okReply(proposalJson("A")), agy: okReply(proposalJson("B")), codex: okReply(evaluationJson()) });
    const r1 = await runDesign({ design: true, card: "HU-7", designers: "claude,agy" }, makeConfig());
    detectHostAgent.mockReturnValue("gemini");
    candidateStatus.mockResolvedValue(["gemini", "agy"].map((name) => ({ name, installed: true, authenticated: true })));
    const calls2 = wireAgents({ claude: okReply(proposalJson("A")), codex: okReply(proposalJson("B")), agy: okReply(evaluationJson()) });
    const r2 = await runDesign({ design: true, card: "HU-7", designers: "claude,codex" }, makeConfig({ reviewer: "gemini", roles: { coder: { provider: "claude" }, reviewer: { provider: "gemini" } } }));
    createAgent.mockClear();
    detectHostAgent.mockReturnValue("agy");
    candidateStatus.mockResolvedValue(["claude", "codex", "agy"].map((name) => ({ name, installed: true, authenticated: true })));
    const r3 = await runDesign({ design: true, card: "HU-7", designers: "claude,codex" }, makeConfig());
    expect(r1.failedNonZero).toBe(false);
    expect(calls1.at(-1)?.provider).toBe("codex");
    expect(r2.failedNonZero).toBe(false);
    expect(calls2.at(-1)?.provider).toBe("agy");
    expect(r3.failedNonZero).toBe(true);
    expect(r3.output).toMatch(/evaluator|judge|clean/i);
    expect(createAgent).not.toHaveBeenCalled();
    expect(r3.dirs).toHaveLength(2);
  });

  it.each([
    ["simpler complexity wins", { complexity: "high", reversibility: "easy", risks: ["r1"] }, { complexity: "low", reversibility: "hard", risks: ["r1", "r2"] }, "decided", "B", "codex"],
    ["higher reversibility breaks complexity tie", { complexity: "medium", reversibility: "hard", risks: ["r1"] }, { complexity: "medium", reversibility: "easy", risks: ["r1", "r2"] }, "decided", "B", "codex"],
    ["fewer risks breaks complexity+reversibility tie", { complexity: "medium", reversibility: "moderate", risks: ["r1", "r2", "r3"] }, { complexity: "medium", reversibility: "moderate", risks: ["r1"] }, "decided", "B", "codex"],
    ["full tie leaves choice to the user", { complexity: "medium", reversibility: "moderate", risks: ["r1"] }, { complexity: "medium", reversibility: "moderate", risks: ["r2"] }, "user_decides", null, null],
  ])("when evaluator finds proposals equivalent: %s", async (_label, propA, propB, outcome, winner, provider) => {
    const calls = wireAgents({ claude: okReply(proposalJson("A", propA)), codex: okReply(proposalJson("B", propB)), agy: okReply(evaluationJson({ verdict: "equivalent", equivalent: true })) });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(false);
    expect(calls).toHaveLength(3);
    expect(runSolomonArbitration).not.toHaveBeenCalled();
    expect(run.json).toMatchObject({ outcome, choice: { winner, provider } });
    expect(outcome === "user_decides" ? /kj adr add/i.test(run.logs) : true).toBe(true);
  });

  it.each([
    ["proposal names an open decision", { open_decisions: ["MARKER_OPEN_DECISION_PROP"] }, { verdict: "A", equivalent: false, open_decisions: [] }, "MARKER_OPEN_DECISION_PROP"],
    ["evaluator names an open decision", { open_decisions: [] }, { verdict: "A", equivalent: false, open_decisions: ["MARKER_OPEN_DECISION_EVAL"] }, "MARKER_OPEN_DECISION_EVAL"],
  ])("picks nothing, points to kj adr add, and never asks Solomon when %s", async (_label, propAOver, evalOver, marker) => {
    const calls = wireAgents({ claude: okReply(proposalJson("A", propAOver)), codex: okReply(proposalJson("B")), agy: okReply(evaluationJson(evalOver)) });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(false);
    expect(calls).toHaveLength(3);
    expect(runSolomonArbitration).not.toHaveBeenCalled();
    expect(run.json).toMatchObject({ outcome: "user_decides", choice: { winner: null, provider: null } });
    expect(run.json?.choice?.open_decisions).toContain(marker);
    expect(run.logs).toMatch(/kj adr add/i);
  });

  it.each([
    ["designer errors", { ok: false, exitCode: 1, error: "503 Service Unavailable" }],
    ["designer answers outside proposal shape", okReply(JSON.stringify({ wrong: true }))],
    ["designer omits a card id in criteria_coverage", okReply(proposalJson("B", { criteria_coverage: { AC1: "MARKER_B_AC1" } }))],
    ["designer gives a criteria_coverage value as an object", okReply(proposalJson("B", { criteria_coverage: { AC1: "MARKER_B_AC1", AC2: { model: "MARKER_NESTED_MODEL" } } }))],
    ["designer gives a criteria_coverage value as a number", okReply(proposalJson("B", { criteria_coverage: { AC1: "MARKER_B_AC1", AC2: 42 } }))],
  ])("on %s: stops naming it, skips evaluator, exits non-zero, and writes outcome failed with metadata only (no proposal text)", async (_label, badReply) => {
    const calls = wireAgents({ claude: okReply(proposalJson("A"), { tokens_in: 100, tokens_out: 50 }), codex: badReply, agy: okReply(evaluationJson()) });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(true);
    expect(calls.some((c) => c.provider === "agy")).toBe(false);
    expect(run.output).toContain("codex");
    expect(run.json).toMatchObject({ outcome: "failed", proposals: null, evaluation: null, choice: null });
    expect(run.json?.error).toContain("codex");
    expect(run.raw).not.toContain("MARKER_PROPOSAL_A_APPROACH");
    expect(typeof run.json?.totals?.duration_ms).toBe("number");
  });

  it("when the evaluator fails after both proposals: exits non-zero and writes outcome failed keeping both proposals with no evaluation", async () => {
    wireAgents({ claude: okReply(proposalJson("A"), { tokens_in: 100, tokens_out: 50 }), codex: okReply(proposalJson("B"), { tokens_in: 200, tokens_out: 80 }), agy: { ok: false, exitCode: 1, error: "evaluator timeout" } });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(true);
    expect(run.output).toContain("agy");
    expect(run.json).toMatchObject({ outcome: "failed", proposals: { A: { approach: "MARKER_PROPOSAL_A_APPROACH" }, B: { approach: "MARKER_PROPOSAL_B_APPROACH" } }, evaluation: null, choice: null });
    expect(run.json?.error).toContain("agy");
    expect(typeof run.json?.calls?.evaluator?.duration_ms).toBe("number");
  });

  it.each([
    ["omits comparison fields", JSON.stringify({ verdict: "A", equivalent: false, tipping_factor: "MARKER_TIPPING_ONLY", open_decisions: [] })],
    ["contradicts verdict A with equivalent true", evaluationJson({ verdict: "A", equivalent: true })],
    ["contradicts verdict equivalent with equivalent false", evaluationJson({ verdict: "equivalent", equivalent: false })],
    ["picks winner A with an empty tipping_factor", evaluationJson({ verdict: "A", equivalent: false, tipping_factor: "" })],
    ["returns empty criteria_coverage", evaluationJson({ criteria_coverage: { A: {}, B: {} } })],
  ])("when the evaluator answers outside the evaluation shape (%s): exits non-zero, keeps both proposals, and writes outcome failed", async (_label, badEval) => {
    wireAgents({ claude: okReply(proposalJson("A"), { tokens_in: 100, tokens_out: 50 }), codex: okReply(proposalJson("B"), { tokens_in: 200, tokens_out: 80 }), agy: okReply(badEval) });
    const run = await runDesign();
    expect(run.failedNonZero).toBe(true);
    expect(run.output).toContain("agy");
    expect(run.json).toMatchObject({ outcome: "failed", proposals: { A: { approach: "MARKER_PROPOSAL_A_APPROACH" }, B: { approach: "MARKER_PROPOSAL_B_APPROACH" } }, evaluation: null, choice: null });
    expect(run.json?.error).toContain("agy");
    expect(run.json?.error).toMatch(/evaluator.*shape|evaluation shape/i);
    expect(typeof run.json?.calls?.evaluator?.duration_ms).toBe("number");
  });

  it("strips undeclared top-level keys from designer proposals before blind A/B evaluation and design.json", async () => {
    const calls = wireAgents({ claude: okReply(proposalJson("A", { provider: "claude", model: "claude-sonnet-4-6", MARKER_EXTRA_FIELD: "MARKER_EXTRA_VALUE" })), codex: okReply(proposalJson("B", { provider: "codex", model: "gpt-5.4", MARKER_EXTRA_FIELD: "MARKER_EXTRA_VALUE" })), agy: okReply(evaluationJson()) });
    const run = await runDesign();
    const evalPrompt = calls.find((c) => c.provider === "agy")?.prompt ?? "";
    const declared = ["approach", "complexity", "criteria_coverage", "open_decisions", "reversibility", "risks", "test_plan"];
    expect(run.failedNonZero).toBe(false);
    expect(run.json?.outcome).toBe("decided");
    expect(evalPrompt).not.toMatch(/MARKER_EXTRA_FIELD|MARKER_EXTRA_VALUE|claude-sonnet-4-6|gpt-5\.4|\b(claude|codex)\b/i);
    expect(Object.keys(run.json?.proposals?.A ?? {}).sort()).toEqual(declared);
    expect(Object.keys(run.json?.proposals?.B ?? {}).sort()).toEqual(declared);
  });

  it("strips extra keys from designer criteria_coverage before blind A/B evaluation and design.json", async () => {
    const calls = wireAgents({ claude: okReply(proposalJson("A", { criteria_coverage: { AC1: "MARKER_A_AC1", AC2: "MARKER_A_AC2", author: "MARKER_NESTED_AUTHOR", AC3: { model: "MARKER_NESTED_MODEL" } } })), codex: okReply(proposalJson("B", { criteria_coverage: { AC1: "MARKER_B_AC1", AC2: "MARKER_B_AC2", author: "MARKER_NESTED_AUTHOR", AC3: { model: "MARKER_NESTED_MODEL" } } })), agy: okReply(evaluationJson()) });
    const run = await runDesign();
    const evalPrompt = calls.find((c) => c.provider === "agy")?.prompt ?? "";
    expect(run.failedNonZero).toBe(false);
    expect(run.json?.outcome).toBe("decided");
    expect(evalPrompt).toContain("MARKER_A_AC1");
    expect(evalPrompt).not.toContain("MARKER_NESTED_AUTHOR");
    expect(evalPrompt).not.toContain("MARKER_NESTED_MODEL");
    expect(run.json?.proposals?.A?.criteria_coverage).toEqual({ AC1: "MARKER_A_AC1", AC2: "MARKER_A_AC2" });
    expect(run.json?.proposals?.B?.criteria_coverage).toEqual({ AC1: "MARKER_B_AC1", AC2: "MARKER_B_AC2" });
  });

  it("redacts designer provider and model names inside proposal text before blind A/B evaluation while keeping original proposals in design.json", async () => {
    const approachA = "As Claude (claude-sonnet-4-6) I propose MARKER_SELF_ID";
    const calls = wireAgents({
      claude: okReply(proposalJson("A", { approach: approachA, risks: ["Codex would miss MARKER_A_RISK_1"], criteria_coverage: { AC1: "gpt-5.4 handles MARKER_A_AC1", AC2: "MARKER_A_AC2" } })),
      codex: okReply(proposalJson("B", { approach: "As Codex (gpt-5.4) I propose MARKER_B_APPROACH", risks: ["Claude would miss MARKER_B_RISK_1"], criteria_coverage: { AC1: "claude-sonnet-4-6 covers MARKER_B_AC1", AC2: "MARKER_B_AC2" } })),
      agy: okReply(evaluationJson()),
    });
    const run = await runDesign();
    const evalPrompt = calls.find((c) => c.provider === "agy")?.prompt ?? "";
    expect(run.failedNonZero).toBe(false);
    expect(run.json?.outcome).toBe("decided");
    expect(evalPrompt).toContain("MARKER_SELF_ID");
    expect(evalPrompt).toContain("[designer]");
    expect(evalPrompt).not.toMatch(/claude|codex|sonnet|gpt-5\.4/i);
    expect(run.json?.proposals?.A?.approach).toBe(approachA);
  });

  it("restricts the evaluator to read-only providers and fails before any agent runs when none is left", async () => {
    const cfg = makeConfig({ reviewer: "aider", roles: { coder: { provider: "claude" }, reviewer: { provider: "aider" } } });
    const flags = { design: true, card: "HU-7", designers: "claude,codex" };
    const calls = wireAgents({ claude: okReply(proposalJson("A")), codex: okReply(proposalJson("B")), agy: okReply(evaluationJson()), aider: okReply(evaluationJson()), gemini: okReply(evaluationJson()) });
    candidateStatus.mockResolvedValue(["gemini", "agy"].map((name) => ({ name, installed: true, authenticated: true })));
    const r1 = await runDesign(flags, cfg);
    createAgent.mockClear();
    candidateStatus.mockResolvedValue(["claude", "codex", "aider", "gemini"].map((name) => ({ name, installed: true, authenticated: true })));
    const r2 = await runDesign(flags, cfg);
    expect({ failed: r1.failedNonZero, eval: calls.at(-1)?.provider, nonRo: calls.some((c) => ["aider", "gemini"].includes(c.provider)) }).toEqual({ failed: false, eval: "agy", nonRo: false });
    expect({ failed: r2.failedNonZero, dirs: r2.dirs.length, called: createAgent.mock.calls.length, out: r2.output }).toMatchObject({ failed: true, dirs: 1, called: 0, out: expect.stringMatching(/evaluator|judge|clean|read-only/i) });
  });

  it("blinds an unconfigured designer's runtime-reported model in the evaluator prompt and records it in design.json", async () => {
    const approachA = "As gpt-5.4 I propose MARKER_RUNTIME_MODEL";
    const calls = wireAgents({ codex: okReply(proposalJson("A", { approach: approachA }), { model: "gpt-5.4" }), claude: okReply(proposalJson("B")), agy: okReply(evaluationJson()) });
    const run = await runDesign({ design: true, card: "HU-7", designers: "codex,claude" }, makeConfig({ roles: {} }));
    const evalPrompt = calls.find((c) => c.provider === "agy")?.prompt ?? "";
    expect({ failed: run.failedNonZero, model: run.json?.calls?.A?.model, approach: run.json?.proposals?.A?.approach, hasMarker: evalPrompt.includes("MARKER_RUNTIME_MODEL"), hasPlaceholder: evalPrompt.includes("[designer]"), leaksModel: /gpt-5\.4/i.test(evalPrompt) }).toEqual({ failed: false, model: "gpt-5.4", approach: approachA, hasMarker: true, hasPlaceholder: true, leaksModel: false });
  });

  it("falls back to claude as evaluator when candidateStatus omits claude and the other read-only providers are designers", async () => {
    detectHostAgent.mockReturnValue("gemini");
    candidateStatus.mockResolvedValue(["codex", "agy", "aider"].map((name) => ({ name, installed: true, authenticated: true })));
    const calls = wireAgents({ codex: okReply(proposalJson("A")), agy: okReply(proposalJson("B")), claude: okReply(evaluationJson()) });
    const run = await runDesign({ design: true, card: "HU-7", designers: "codex,agy" }, makeConfig());
    expect({ failed: run.failedNonZero, outcome: run.json?.outcome, provider: calls.at(-1)?.provider, method: calls.at(-1)?.method }).toEqual({ failed: false, outcome: "decided", provider: "claude", method: "reviewTask" });
  });
});
