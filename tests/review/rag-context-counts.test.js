// HU-6215: the RAG context kj gives a card's tester and coder counts for that card's review, in any checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { keepCardQueries, readCardQueries, startCardQueries } from "../../src/review/rag-card-ledger.js";
import { readRagLedger } from "../../src/review/rag-ledger.js";
import { checkRagRequirement } from "../../src/review/rag-requirement.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const [answers, reviewMock] = vi.hoisted(() => [{ sources: [] }, vi.fn()]);
vi.mock("../../src/rag/project-store.js", () => ({ openProjectStore: () => ({ close() {} }), openLibraryStore: () => ({ close() {} }), projectDbPath: () => "" }));
vi.mock("../../src/rag/vec-store.js", async (orig) => ({ ...(await orig()), countChunks: () => 3, countProjectSources: () => 3 }));
vi.mock("../../src/rag/migrate.js", () => ({ countProjectChunks: () => 3, countProjectSources: () => 3, emptyIndexRemedy: () => "", migrateProjectIndex() {} }));
vi.mock("../../src/rag/governed-embedder.js", () => ({ makeGovernedEmbedder: () => ({}) }));
vi.mock("../../src/rag/retriever.js", () => ({ query: async () => answers.sources.map((source) => ({ source, text: "MARKER_CODE", kind: "code", score: 1 })) }));
vi.mock("../../src/rag/path-hits.js", () => ({ pathNamedHits: () => [], withPathNamedHits: (_p, ranked) => ranked }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR", blocking: [], advisory: [], totalProject: 0, covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));

const [{ createAgent }, { ragQueryCommand }, { testAuthorCommand }, { codeCommand }, { reviewGateCommand }, { commitCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/rag.js"), import("../../src/commands/test-author.js"),
  import("../../src/commands/code.js"), import("../../src/commands/review-gate.js"), import("../../src/commands/commit.js"),
]);

const [CARD, BRANCH] = ["HU-6215", "feat/HU-6215-ctx"];
const TEST_BODY = "import { expect, it } from 'vitest';\nit('MARKER_RED', () => { expect(false).toBe(true); });\n";
const SETUPS = [
  { name: "main checkout without CLAUDECODE", inLane: false, claude: "" },
  { name: "main checkout with CLAUDECODE", inLane: false, claude: "1" },
  { name: "lane without CLAUDECODE", inLane: true, claude: "" },
  { name: "lane with CLAUDECODE", inLane: true, claude: "1" },
];

let tmp, main, lane, plansDir, cwd0, exit0, plans0, logs;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const put = (dir, rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const logger = { info: (m) => logs.push(String(m)), warn() {}, error() {} };
const cfg = (dir) => ({
  projectDir: dir, base_branch: "main", coder: "claude", development: { methodology: "tdd" }, link: { session_count: false },
  rag: { autoUpdate: { onRun: false } },
  roles: { coder: { provider: "claude", model: "claude-sonnet-4-6" }, reviewer: { provider: "codex", model: "gpt-5.3-codex" }, solomon: { provider: "gemini", model: "gemini-3-pro" } },
});
const ask = (dir, hits, text = "what does it do") => {
  answers.sources = hits.map((h) => path.join(dir, h));
  return ragQueryCommand({ text, config: cfg(dir), logger, flags: { noRagUpdate: true, json: true } });
};
const writeSentinel = (dir, sessions) => fs.writeFileSync(path.join(dir, ".karajan", "harness", "sentinel-state.json"), JSON.stringify({ sessions }));
const initCheckout = async ({ inLane, claude }) => {
  vi.stubEnv("CLAUDECODE", claude);
  const dir = inLane ? lane : main;
  if (inLane) git(lane, "checkout", "-qb", BRANCH);
  else git(main, "checkout", "-qb", BRANCH);
  installSentinelHooks({ projectDir: dir, logger });
  writeSentinel(dir, {});
  process.chdir(dir);
  await savePlan(dir, { planId: "p-6215", version: 2, hus: [{ id: "hu_6215", short_id: CARD, title: "MARKER_CARD", status: "running", acceptance_criteria: ["Given MARKER_AC"] }] });
  return dir;
};
const testerDeps = (dir, launch) => ({
  assertAgentsAvailable: vi.fn(), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), launch,
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { put(dir, "tests/a.test.js", TEST_BODY); return { ok: true, output: "done", exitCode: 0, provider: "gemini" }; }) })),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
    fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: path.join(cwd, "tests/a.test.js"), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red"] }] }] }));
    return { exitCode: 1, output: "" };
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
  [cwd0, exit0, plans0, process.exitCode] = [process.cwd(), process.exitCode, process.env.KJ_PLANS_DIR, 0];
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-rag-ctx-")));
  main = path.join(tmp, "main");
  lane = path.join(main, ".kj", "worktrees", "lane");
  plansDir = path.join(tmp, "plans");
  fs.mkdirSync(main);
  fs.mkdirSync(plansDir);
  process.env.KJ_PLANS_DIR = plansDir;
  logs = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  git(main, "init", "-q", "-b", "main");
  git(main, "config", "user.name", "MARKER_AUTHOR");
  git(main, "config", "user.email", "marker@example.test");
  put(main, ".gitignore", ".karajan/\n");
  put(main, "package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(main, "src/a.js", "export const MARKER_A = 0;\n");
  put(main, "src/sibling.js", "const MARKER_S = 0;\n");
  put(main, "src/need.js", "export const MARKER_NEED = 0;\n");
  put(main, "other/unasked.js", "export const MARKER_U = 0;\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "chore: base");
  git(main, "worktree", "add", "-q", "--detach", lane);
  reviewMock.mockImplementation(async ({ diff, projectDir, sonar, rag, ui }) =>
    saveVerdict(projectDir, diff, { branch: BRANCH, reviewer: "codex", model: "gpt-5.3-codex", unanchored: [], sonar, rag, ui, verdict: "approved", issues: [] }));
});

afterEach(() => {
  process.chdir(cwd0);
  process.exitCode = exit0;
  if (plans0 === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = plans0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("HU-6215 RAG context counts in any checkout", () => {
  it.each(SETUPS)("$name: tester and coder RAG context passes review for hit, sibling and new file and reaches commit", async (setup) => {
    const dir = await initCheckout(setup);
    answers.sources = [path.join(dir, "src/a.js")];
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async () => {
        put(dir, "src/a.js", "export const MARKER_A = 1;\n");
        put(dir, "src/sibling.js", "const MARKER_S = 1;\n");
        put(dir, "brand/new.js", "const MARKER_N = 1;\n");
        return { ok: true, output: "done", exitCode: 0, provider: "claude" };
      }),
    }));
    const launched = [];
    const launch = vi.fn(async ({ command }) => {
      launched.push(command);
      if (command.startsWith("kj code ")) return codeCommand({ task: null, config: cfg(dir), logger, flags: { card: CARD, brief: true, cycle: true }, deps: { launch } });
      if (command.startsWith("kj review ")) return reviewGateCommand({ config: cfg(dir), logger, flags: { staged: true, cycle: true }, deps: { launch } });
      if (command.startsWith("kj commit ")) return commitCommand({ config: cfg(dir), logger, flags: { card: CARD, cycle: true }, deps: { launch, runTests: vi.fn(async () => ({ status: "green" })), runRole: async () => ({ output: JSON.stringify({ header: "feat: MARKER_COMMIT", body: "" }), provider: "claude", model: "claude-sonnet-4-6" }) } });
      return { ok: true };
    });

    await testAuthorCommand({ config: cfg(dir), logger, flags: { card: CARD, cycle: true }, deps: testerDeps(dir, launch) });

    const req = checkRagRequirement({ stagedFiles: ["src/a.js", "src/sibling.js", "brand/new.js"], newFiles: ["brand/new.js"], ledger: readRagLedger(dir, { cardId: CARD }) });
    expect(logs.filter((m) => /RAG context: \d+ file\(s\)/.test(m))).toHaveLength(2);
    expect(req).toMatchObject({ ok: true, mode: "pass", covered: ["src/a.js", "src/sibling.js", "brand/new.js"] });
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(reviewMock.mock.calls[0][0].rag).toMatchObject({ mode: "pass", covered: expect.arrayContaining(["src/a.js", "src/sibling.js", "brand/new.js"]) });
    expect(launched).toContain(`kj commit --card ${CARD} --cycle`);
    expect(readCardEvents(dir, CARD).some((e) => e.command === `kj commit --card ${CARD} --cycle` && e.next === `kj pr --card ${CARD} --cycle`)).toBe(true);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("feat: MARKER_COMMIT");
  });

  it("main checkout: a typed query counts for its branch's card only, never base, detached, or another branch", async () => {
    vi.stubEnv("CLAUDECODE", "");
    installSentinelHooks({ projectDir: main, logger });
    writeSentinel(main, {});

    await ask(main, ["base/x.js"], "MARKER_ON_BASE");
    git(main, "checkout", "-q", "--detach");
    await ask(main, ["detached/x.js"], "MARKER_DETACHED");

    git(main, "checkout", "-qb", "feat/HU-1-one");
    await ask(main, ["src/a.js"], "MARKER_HU1_QUERY");
    const hu1 = readRagLedger(main, { cardId: "HU-1" });
    expect(checkRagRequirement({ stagedFiles: ["base/x.js"], ledger: hu1 }).ok).toBe(false);
    expect(checkRagRequirement({ stagedFiles: ["detached/x.js"], ledger: hu1 }).ok).toBe(false);
    expect(checkRagRequirement({ stagedFiles: ["src/a.js", "src/sibling.js"], ledger: hu1 })).toMatchObject({ ok: true, mode: "pass" });

    git(main, "checkout", "-qb", "feat/HU-2-two");
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(main, { cardId: "HU-2" }) }).ok).toBe(false);
    await ask(main, ["other/unasked.js"], "MARKER_HU2_QUERY");
    expect(checkRagRequirement({ stagedFiles: ["other/unasked.js"], ledger: readRagLedger(main, { cardId: "HU-2" }) }).ok).toBe(true);

    git(main, "checkout", "-q", "feat/HU-1-one");
    expect(checkRagRequirement({ stagedFiles: ["other/unasked.js"], ledger: readRagLedger(main, { cardId: "HU-1" }) }).ok).toBe(false);
  });

  it.each(SETUPS)("$name: refuses a changed source nobody asked about", async (setup) => {
    const dir = await initCheckout(setup);
    startCardQueries(dir, CARD);
    await ask(dir, ["src/a.js"], "MARKER_ASKED_A");
    if (setup.claude) {
      const ts = Date.now();
      writeSentinel(dir, { s1: { at: ts, rag_hits: ["src/a.js"], rag_queries: [{ ts, text: 'kj rag query "MARKER_ASKED_A"', hits: ["src/a.js"] }] } });
    }
    keepCardQueries(dir, CARD);
    const res = checkRagRequirement({ stagedFiles: ["other/unasked.js"], ledger: readRagLedger(dir, { cardId: CARD }) });
    expect(res).toMatchObject({ ok: false, mode: "block", uncovered: ["other/unasked.js"] });
  });

  it.each([false, true])("counts hook sessions without a kj record of a typed query (inLane=%s)", async (inLane) => {
    const dir = await initCheckout({ name: "hook", inLane, claude: "1" });
    await ask(dir, ["src/a.js"], "MARKER_TYPED");
    const harness = path.join(dir, ".karajan", "harness");
    expect(fs.readdirSync(harness).filter((f) => f.startsWith("rag-cli-"))).toEqual([]);
    const ts = Date.now();
    writeSentinel(dir, {
      s1: { at: ts, rag_hits: ["src/a.js"], rag_queries: [{ ts, text: 'kj rag query "MARKER_TYPED"', hits: ["src/a.js"] }] },
      s2: { at: ts + 1, rag_hits: ["other/hook.js"], rag_queries: [{ ts: ts + 1, text: 'kj rag query "MARKER_TYPED"', hits: ["other/hook.js"] }] },
    });
    startCardQueries(dir, CARD, { now: ts - 1 });
    keepCardQueries(dir, CARD);
    const ledger = readRagLedger(dir, { cardId: CARD });
    if (inLane) {
      expect(ledger.queries).toHaveLength(2);
      expect(checkRagRequirement({ stagedFiles: ["src/a.js", "other/hook.js"], ledger })).toMatchObject({ ok: true, mode: "pass", queries: 2 });
    } else {
      expect(ledger.queries).toEqual([{ ts: ts + 1, text: 'kj rag query "MARKER_TYPED"', hits: ["other/hook.js"] }]);
      expect(checkRagRequirement({ stagedFiles: ["other/hook.js"], ledger })).toMatchObject({ ok: true, mode: "pass", queries: 1 });
      expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger })).toMatchObject({ ok: false, mode: "block", uncovered: ["src/a.js"] });
    }
  });

  it("main checkout: same query asked within a minute on two branches of the card stays kept for each branch", async () => {
    let t = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => t);
    await initCheckout({ name: "branches", inLane: false, claude: "" });
    await ask(main, ["src/a.js"], "MARKER_SAME_TEXT");
    keepCardQueries(main, CARD);
    t += 10_000;
    git(main, "checkout", "-qb", `${BRANCH}-b`);
    await ask(main, ["other/unasked.js"], "MARKER_SAME_TEXT");
    keepCardQueries(main, CARD);
    git(main, "checkout", "-qb", "feat/HU-9999-filler");
    for (let i = 0; i < 60; i += 1) { t += 1; await ask(main, ["src/sibling.js"], `MARKER_FILLER_${i}`); }

    git(main, "checkout", "-q", BRANCH);
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(main, { cardId: CARD }) })).toMatchObject({ ok: true, mode: "pass", queries: 1 });
    expect(checkRagRequirement({ stagedFiles: ["other/unasked.js"], ledger: readRagLedger(main, { cardId: CARD }) }).ok).toBe(false);
    git(main, "checkout", "-q", `${BRANCH}-b`);
    expect(checkRagRequirement({ stagedFiles: ["other/unasked.js"], ledger: readRagLedger(main, { cardId: CARD }) })).toMatchObject({ ok: true, mode: "pass", queries: 1 });
    expect(checkRagRequirement({ stagedFiles: ["src/a.js"], ledger: readRagLedger(main, { cardId: CARD }) }).ok).toBe(false);
  });

  it.each([false, true])("keeps a query asked again 20s later from the same terminal before and after keepCardQueries (inLane=%s)", async (inLane) => {
    let t = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const dir = await initCheckout({ name: "repeat", inLane, claude: "" });
    startCardQueries(dir, CARD);
    await ask(dir, ["src/a.js"], "MARKER_ASK_AGAIN");
    keepCardQueries(dir, CARD);
    t += 20_000;
    await ask(dir, ["src/a.js"], "MARKER_ASK_AGAIN");
    expect(readRagLedger(dir, { cardId: CARD }).queries.filter((q) => q.text === "MARKER_ASK_AGAIN")).toHaveLength(2);
    keepCardQueries(dir, CARD);
    expect(readRagLedger(dir, { cardId: CARD }).queries.filter((q) => q.text === "MARKER_ASK_AGAIN")).toHaveLength(2);
  });

  it("main checkout: keeping a card on another branch or detached HEAD returns no other branch's queries", async () => {
    await initCheckout({ name: "keep branch isolation", inLane: false, claude: "" });
    await ask(main, ["src/a.js"], "MARKER_KEPT_A");
    keepCardQueries(main, CARD);
    git(main, "checkout", "-qb", "feat/HU-2-two");
    expect(keepCardQueries(main, CARD)).toEqual({ queries: [], hits: [] });
    git(main, "checkout", "-q", "--detach");
    expect(keepCardQueries(main, CARD)).toEqual({ queries: [], hits: [] });
    git(main, "checkout", "-q", BRANCH);
    expect(readCardQueries(main, CARD)).toMatchObject({ queries: [expect.objectContaining({ text: "MARKER_KEPT_A" })], hits: ["src/a.js"] });
  });

  it("does not return kept card queries when their branch becomes the configured base", async () => {
    await initCheckout({ name: "new base", inLane: false, claude: "" });
    startCardQueries(main, CARD);
    await ask(main, ["src/a.js"], "MARKER_BEFORE_BASE");
    keepCardQueries(main, CARD);
    expect(readCardQueries(main, CARD).hits).toContain("src/a.js");
    const harness = path.join(main, ".karajan", "harness");
    for (const file of fs.readdirSync(harness).filter((f) => f.startsWith("rag-cli-"))) fs.unlinkSync(path.join(harness, file));
    writeSentinel(main, {});
    const ledger = readRagLedger(main, { cardId: CARD, config: { ...cfg(main), base_branch: BRANCH } });
    expect(ledger.queries).toEqual([]);
    expect(ledger.hits).toEqual([]);
  });

  it.each(SETUPS)("$name: running the command named in the refusal makes the next review pass", async (setup) => {
    const dir = await initCheckout(setup);
    const first = checkRagRequirement({ stagedFiles: ["src/need.js"], ledger: readRagLedger(dir, { cardId: CARD }) });
    expect(first.ok).toBe(false);
    expect(first.reason).toContain("kj rag query");

    await ask(dir, ["src/need.js"], "MARKER_RECOVER");
    if (setup.claude) {
      const ts = Date.now();
      writeSentinel(dir, { s1: { at: ts, rag_hits: ["src/need.js"], rag_queries: [{ ts, text: 'kj rag query "MARKER_RECOVER"', hits: ["src/need.js"] }] } });
    }
    const second = checkRagRequirement({ stagedFiles: ["src/need.js"], ledger: readRagLedger(dir, { cardId: CARD }) });
    expect(second).toMatchObject({ ok: true, mode: "pass", covered: ["src/need.js"] });
  });

  it("main checkout with CLAUDECODE: reviewGateCommand reaches the reviewer after codeCommand", async () => {
    await initCheckout({ name: "gate", inLane: false, claude: "1" });
    put(main, "tests/a.test.js", TEST_BODY);
    put(main, `.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({ card: CARD, red: "verified", files: [{ path: "tests/a.test.js", sha256: sha(TEST_BODY) }] }));
    answers.sources = [path.join(main, "src/a.js")];
    createAgent.mockImplementation(() => ({
      runTask: vi.fn(async () => {
        put(main, "src/a.js", "export const MARKER_A = 2;\n");
        return { ok: true, output: "done", exitCode: 0, provider: "claude" };
      }),
    }));

    await codeCommand({ task: null, config: cfg(main), logger, flags: { card: CARD } });
    git(main, "add", "src/a.js", "tests/a.test.js");
    const verdict = await reviewGateCommand({ config: cfg(main), logger, flags: { staged: true } });

    expect(verdict.verdict).toBe("approved");
    expect(reviewMock).toHaveBeenCalledTimes(1);
    expect(reviewMock.mock.calls[0][0].rag).toMatchObject({ mode: "pass", covered: expect.arrayContaining(["src/a.js"]) });
  });
});
