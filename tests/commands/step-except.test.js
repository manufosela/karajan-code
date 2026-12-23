// HU-5833 (ADR 0087): kj step-except is a human act signed on the phone over card, step, current diff and reason.
// The signed exception admits that one step once for that exact diff, records it in the governance log, and refuses
// another step, another diff, another card, an unverified signer or a second use.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyDecisionChain } from "@karajan-family/governance";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { setNormalLevel } from "../_fixtures/set-normal-level.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { classifyCommand } from "../../src/cli/advanced-commands.js";
import { registerMeta } from "../../src/cli/register-meta.js";
import { explainAct } from "../../src/harden/act-sign.js";
import { CRITICAL_ACTS, HUMAN_ACTS } from "../../src/harden/human-act.js";
import { canonicalPayload } from "../../src/harden/phone-sign.js";
import { assertStep } from "../../src/hu/step-gate.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const loadStepExcept = async () => {
  try { return (await import("../../src/commands/step-except.js")).stepExceptCommand; }
  catch { return null; }
};

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn() }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));

const [{ createAgent }, { resolveCardContext }, { codeCommand }] = await Promise.all([
  import("../../src/agents/index.js"),
  import("../../src/prompts/card-context.js"),
  import("../../src/commands/code.js"),
]);

const [CARD_ID, OTHER_CARD, BRANCH] = ["HU-7", "HU-8", "feat/HU-7-step-except"];
const [TEST_PATH, CODE_PATH] = ["tests/feature.test.js", "src/feature.js"];
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_V1', () => { expect(false).toBe(true); });\n";
const CODE_V1 = "export const MARKER_CODE_V1 = 1;\n";
const CODE_V2 = "export const MARKER_CODE_V2 = 2;\n";
const NO_PR = async () => ({ pr: null, warning: null });
const HUMAN = { env: {}, tty: true, ancestry: { readProc: () => ({ ppid: 1, cmd: "bash" }) }, confirm: (nonce) => nonce };
const card = {
  huId: CARD_ID,
  title: "MARKER_CARD_TITLE",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC_1" }],
  external: false,
  tier: "trivial",
  coderModel: null,
};

let repo, home, exitBefore, keyPair, signerPub;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const pubRaw = (publicKey) => publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

const enrollRoster = (keys) => put(".karajan/supervisor-signers.json", JSON.stringify({ signers: keys.map((publicKey) => ({ publicKey })) }, null, 2));

const makePhone = ({ privateKey = keyPair.privateKey, signer = signerPub, rejectReason = null } = {}) => {
  const calls = [];
  const request = async (req) => {
    calls.push(req);
    if (rejectReason) return { ok: false, reason: rejectReason };
    const challenge = { cid: `c-${calls.length}`, nonce: `n-${calls.length}`, project: req.project, v: 2, kjVersion: req.kjVersion, issuedMs: 1, expiresMs: 2 };
    const signature = sign(null, Buffer.from(canonicalPayload({ ...challenge, files: req.files }), "utf8"), privateKey).toString("base64");
    return { ok: true, block: { ...challenge, signer, signature } };
  };
  return { calls, request };
};

const runExcept = (stepExceptCommand, { cardId = CARD_ID, step = "code", why = "MARKER_WHY_DOC_ONLY", deps, phone } = {}) => stepExceptCommand({
  card: cardId,
  step,
  why,
  base: "main",
  projectDir: repo,
  home,
  kjVersion: "0.0.0-test",
  readPr: NO_PR,
  deps: deps ?? { ...HUMAN, phone: { request: (phone ?? makePhone()).request } },
  print: () => {},
});

const readDecisions = () => {
  const file = join(repo, ".karajan", "policy-decisions.jsonl");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.trim()) : [];
  return { lines, entries: lines.map((l) => JSON.parse(l)) };
};

const settleWithSolomon = async (code = CODE_V1) => {
  put(TEST_PATH, TEST_V1);
  put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, red: "verified", files: [{ path: TEST_PATH, sha256: sha(TEST_V1) }] }));
  put(CODE_PATH, code);
  git("add", CODE_PATH);
  await saveVerdict(repo, git("diff", "--cached"), {
    branch: BRANCH, verdict: "approved", reviewer: "solomon:agy", issues: [], arbitration: { ruling: "approve", reasoning: "MARKER_SOLOMON_OK" },
  });
};

beforeEach(() => {
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  vi.clearAllMocks();
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-step-except-repo-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "kj-step-except-home-")));
  keyPair = generateKeyPairSync("ed25519");
  signerPub = pubRaw(keyPair.publicKey);
  resolveCardContext.mockResolvedValue(card);
  createAgent.mockReturnValue({ runTask: vi.fn(async () => ({ ok: true, output: "done", exitCode: 0, provider: "claude" })) });
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("src/base.js", "export const MARKER_BASE = 0;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", BRANCH);
  enrollRoster([signerPub]);
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("kj step-except catalog and CLI wiring (HU-5833)", () => {
  it("is a critical human act with a phone explanation and CLI options --card, --step, --why", () => {
    expect(HUMAN_ACTS["step-except"]).toMatchObject({ module: "src/commands/step-except.js" });
    expect(HUMAN_ACTS["step-except"].label).toContain("kj step-except");
    expect(CRITICAL_ACTS.has("step-except")).toBe(true);
    expect(explainAct("step-except")).toContain("Qué se va a hacer:");
    const program = new Command().exitOverride();
    registerMeta(program, { pkgVersion: "0.0.0-test" });
    const cmd = program.commands.find((c) => c.name() === "step-except");
    expect(cmd).toBeDefined();
    expect(cmd.options.map((o) => o.long)).toEqual(expect.arrayContaining(["--card", "--step", "--why"]));
    expect(classifyCommand("step-except")).not.toBe("unknown");
  });
});

describe("AC1: human act refusal, validation, and phone signing over card, step, diff and reason", () => {
  it.each([
    ["CLAUDECODE env", { env: { CLAUDECODE: "1" } }, /acto humano/],
    ["KJ_NON_INTERACTIVE env", { env: { KJ_NON_INTERACTIVE: "1" } }, /acto humano/],
    ["non-TTY terminal", { tty: false }, /acto humano/],
    ["agent process ancestry", { ancestry: { readProc: (p) => (p === 4242 ? { ppid: 1, cmd: "claude --session" } : { ppid: 4242, cmd: "node kj" }) } }, /agente/],
    ["wrong terminal confirmation", { confirm: () => "wrong" }, /confirmación/],
  ])("refuses %s without contacting the phone or admitting the step", async (_label, over, pattern) => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    const phone = makePhone();
    await expect(runExcept(stepExceptCommand, { deps: { ...HUMAN, ...over, phone: { request: phone.request } } })).rejects.toThrow(pattern);
    expect(phone.calls).toHaveLength(0);
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code", base: "main", readPr: NO_PR })).legal).toBe(false);
  });

  it("refuses empty --why, unknown --step, an already-legal step, and a missing or rejected phone signature", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    await expect(runExcept(stepExceptCommand, { why: "   " })).rejects.toThrow(/--why|reason/i);
    await expect(runExcept(stepExceptCommand, { step: "MARKER_UNKNOWN_STEP" })).rejects.toThrow(/step/i);
    await expect(runExcept(stepExceptCommand, { step: "test" })).rejects.toThrow(/legal/i);
    const rejected = makePhone({ rejectReason: "rechazada en el móvil" });
    await expect(runExcept(stepExceptCommand, { phone: rejected })).rejects.toThrow(/móvil|rechaz/i);
    setNormalLevel(repo);
    await expect(runExcept(stepExceptCommand, { deps: { ...HUMAN, phone: { enrolled: () => false, request: makePhone().request } } })).rejects.toThrow(/phone|móvil|firma/i);
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code", base: "main", readPr: NO_PR })).legal).toBe(false);
  });

  it("the phone signs card, step, current diff and reason: changing any one changes the signed payload", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    const phone = makePhone();
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_A", phone });
    await runExcept(stepExceptCommand, { cardId: OTHER_CARD, step: "code", why: "MARKER_WHY_A", phone });
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "review", why: "MARKER_WHY_A", phone });
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_B", phone });
    put("src/delta.js", "export const MARKER_DELTA = 1;\n");
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_A", phone });

    const [baseReq, diffCard, diffStep, diffWhy, diffTree] = phone.calls;
    expect(baseReq.files.length).toBeGreaterThan(0);
    expect(JSON.stringify(baseReq.changes)).toContain(CARD_ID);
    expect(JSON.stringify(baseReq.changes)).toContain("code");
    expect(JSON.stringify(baseReq.changes)).toContain("MARKER_WHY_A");
    expect(JSON.stringify(diffCard.files)).not.toBe(JSON.stringify(baseReq.files));
    expect(JSON.stringify(diffStep.files)).not.toBe(JSON.stringify(baseReq.files));
    expect(JSON.stringify(diffWhy.files)).not.toBe(JSON.stringify(baseReq.files));
    expect(JSON.stringify(diffTree.files)).not.toBe(JSON.stringify(baseReq.files));
  });
});

describe("AC2 & AC3: one-time admission for the exact diff, governance log, and refusals on mismatch or reuse", () => {
  it("admits the excepted step once for that card and diff, logs it in the governance log, and refuses a second use, another step, or another card", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_DOC_ONLY" });

    // Another step or another card is refused without consuming the signed exception.
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "review", base: "main", readPr: NO_PR })).legal).toBe(false);
    expect((await assertStep({ projectDir: repo, cardId: OTHER_CARD, step: "code", base: "main", readPr: NO_PR })).legal).toBe(false);

    // Exact match is admitted once and logged in the hash-chained governance log with its reason.
    const first = await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code", base: "main", readPr: NO_PR });
    expect(first.legal).toBe(true);
    const { lines, entries } = readDecisions();
    expect(verifyDecisionChain(lines).ok).toBe(true);
    const logged = entries.find((e) => e.decision === "exempt" && e.card === CARD_ID && e.step === "code");
    expect(logged).toBeDefined();
    expect(logged.why ?? logged.reason).toBe("MARKER_WHY_DOC_ONLY");

    // Second use is refused again.
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code", base: "main", readPr: NO_PR })).legal).toBe(false);
  });

  it("refuses another diff that the table also refuses, and admits only the signed diff", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    await settleWithSolomon(CODE_V1);
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "review", why: "MARKER_WHY_RECHECK" });

    // A second diff with its own Solomon approval is also refused by the table; the first diff's exception must not admit it.
    await settleWithSolomon(CODE_V2);
    const otherDiff = await assertStep({ projectDir: repo, cardId: CARD_ID, step: "review", base: "main", readPr: NO_PR });
    expect(otherDiff.state).toBe("settled_by_solomon");
    expect(otherDiff.legal).toBe(false);

    // Restoring the signed diff matches once; a second try refuses again.
    put(CODE_PATH, CODE_V1);
    git("add", CODE_PATH);
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "review", base: "main", readPr: NO_PR })).legal).toBe(true);
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "review", base: "main", readPr: NO_PR })).legal).toBe(false);
  });

  it("refuses an exception whose signer is no longer in the repo roster", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_ROSTER" });
    const other = generateKeyPairSync("ed25519");
    enrollRoster([pubRaw(other.publicKey)]);
    expect((await assertStep({ projectDir: repo, cardId: CARD_ID, step: "code", base: "main", readPr: NO_PR })).legal).toBe(false);
  });

  it("end-to-end with kj code --card: runs the coder once with the signed exception, keeps the log, and refuses a second run", async () => {
    const stepExceptCommand = await loadStepExcept();
    expect(stepExceptCommand).toBeTypeOf("function");
    await runExcept(stepExceptCommand, { cardId: CARD_ID, step: "code", why: "MARKER_WHY_E2E_CODE" });
    const config = { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } };
    const logger = createNoopLoggerWithContext();
    vi.spyOn(console, "log").mockImplementation(() => {});

    const first = await codeCommand({ task: "MARKER_TASK_ONCE", config, logger, flags: { card: CARD_ID, brief: true, base: "main" } });
    expect(first.ok).toBe(true);
    expect(createAgent).toHaveBeenCalledTimes(1);

    const { lines, entries } = readDecisions();
    expect(verifyDecisionChain(lines).ok).toBe(true);
    const logged = entries.find((e) => e.decision === "exempt" && e.card === CARD_ID && e.step === "code");
    expect(logged?.why ?? logged?.reason).toBe("MARKER_WHY_E2E_CODE");

    const second = await codeCommand({ task: "MARKER_TASK_TWICE", config, logger, flags: { card: CARD_ID, brief: true, base: "main" } });
    expect(second.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(createAgent).toHaveBeenCalledTimes(1);
  });
});
