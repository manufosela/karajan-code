// HU-5672: kj test switches to roles.tester.fallback on quota or rate-limit exhaustion, never uses the coder's agent, and keeps today's stop-with-reset behavior without a backup.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const CARD_ID = "HU-5672";
const TEST_PATH = "tests/slugify.test.js";
const TEST_BODY = 'import { expect, it } from "vitest"; it("MARKER_HU5672_TEST", () => { expect(1).toBe(2); });\n';
const CONTRACT_REL = `.karajan/harness/test-contract/${CARD_ID}.json`;
const CARD = {
  huId: CARD_ID,
  title: "tester backup on quota exhaustion",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Then kj test switches to the configured backup" }],
};

let repo, logger, exitBefore;

const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const contractPath = () => join(repo, CONTRACT_REL);
const readContractFile = () => JSON.parse(readFileSync(contractPath(), "utf8"));
const logged = (log, ...levels) => levels.flatMap((lvl) => log[lvl].mock.calls.flat()).map(String).join("\n");
const futureIso = (hours = 5) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
const makeConfig = (roles, coder = "claude") => ({ projectDir: repo, coder, roles: { coder: { provider: coder }, ...roles } });

const failingAgent = (error, exitCode = 1) => ({
  runTask: vi.fn(async () => ({ ok: false, exitCode, error })),
});

const writingAgent = (files = { [TEST_PATH]: TEST_BODY }) => ({
  runTask: vi.fn(async () => {
    Object.entries(files).forEach(([rel, text]) => put(rel, text));
    return { ok: true, output: "done", exitCode: 0 };
  }),
});

const failingVitest = ({ args }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
  writeFileSync(out, JSON.stringify({
    testResults: [{
      name: join(repo, TEST_PATH),
      status: "failed",
      message: "",
      assertionResults: [{ status: "failed", failureMessages: ["AssertionError: MARKER_HU5672_RED"] }],
    }],
  }));
  return { exitCode: 1, output: "" };
};

const makeDeps = (agentsByProvider) => {
  const createdConfigs = [];
  const createAgent = vi.fn((provider, cfg) => {
    createdConfigs.push({ provider, config: cfg });
    const agent = agentsByProvider[provider];
    if (!agent) throw new Error(`unexpected provider requested: ${provider}`);
    return agent;
  });
  return {
    createdConfigs,
    deps: {
      resolveCardContext: vi.fn(async () => CARD),
      assertAgentsAvailable: vi.fn(),
      createAgent,
      resolveRagContext: vi.fn(async () => null),
      pinnedCommands: vi.fn(async () => ({})),
      runTestFiles: vi.fn(failingVitest),
      takeCard: vi.fn(),
    },
  };
};

const runKjTest = (config, deps) => testAuthorCommand({ config, logger, flags: { card: CARD_ID }, deps });

beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, logger] = [mkdtempSync(join(tmpdir(), "kj-test-fallback-")), createNoopLoggerWithContext()];
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", "export const a = 1;\n");
  put(".gitignore", ".karajan/\n");
  git("add", "-A");
  git("commit", "-qm", "init"); git("checkout", "-qb", "work");
});

afterEach(() => {
  process.exitCode = exitBefore;
  rmSync(repo, { recursive: true, force: true });
});

describe("kj test tester backup on quota exhaustion (HU-5672)", () => {
  it("switches to roles.tester.fallback in the same command on quota exhaustion, records the backup as ranBy, and says which agent wrote the tests and why", async () => {
    const resetAt = futureIso(5);
    const agy = failingAgent(`You've hit your usage limit · resets at ${resetAt}`);
    const codex = writingAgent();
    const { deps, createdConfigs } = makeDeps({ agy, codex });
    const config = makeConfig({
      tester: { provider: "agy", model: "gemini-3-pro", fallback: { provider: "codex", model: "gpt-5.4" } },
    });

    const res = await runKjTest(config, deps);
    const logs = logged(logger, "info", "warn");
    const codexCall = createdConfigs.find((c) => c.provider === "codex");

    expect(res).toMatchObject({ ok: true, card: CARD_ID, ranBy: "codex", red: "verified" });
    expect(agy.runTask).toHaveBeenCalledTimes(1);
    expect(codex.runTask).toHaveBeenCalledTimes(1);
    expect(codexCall?.config?.roles?.tester?.model).toBe("gpt-5.4");
    expect(existsSync(contractPath())).toBe(true);
    expect(readContractFile()).toMatchObject({
      card: CARD_ID,
      ranBy: "codex",
      red: "verified",
      files: [{ path: TEST_PATH, sha256: sha(TEST_BODY) }],
    });
    expect(logs).toContain("codex");
    expect(logs).toContain("agy");
    expect(logs).toMatch(/quota|usage limit|rate.?limit|limit/i);
    expect(logged(logger, "info")).toContain("codex");
  });

  it("switches to roles.tester.fallback on rate-limit exhaustion even when the primary tester resolves from roles.solomon", async () => {
    const agy = failingAgent("429 Too Many Requests: rate limit exceeded");
    const codex = writingAgent();
    const { deps } = makeDeps({ agy, codex });
    const config = makeConfig({
      solomon: { provider: "agy", model: "gemini-3-pro" },
      tester: { fallback: { provider: "codex", model: "gpt-5.4" } },
    });

    const res = await runKjTest(config, deps);
    const logs = logged(logger, "info", "warn");

    expect(res).toMatchObject({ ok: true, card: CARD_ID, ranBy: "codex", red: "verified" });
    expect(agy.runTask.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(codex.runTask).toHaveBeenCalledTimes(1);
    expect(readContractFile().ranBy).toBe("codex");
    expect(logs).toContain("codex");
    expect(logs).toContain("agy");
    expect(logs).toMatch(/quota|rate.?limit|429|limit/i);
    expect(logged(logger, "info")).toContain("codex");
  });

  it("walks a chained roles.tester.fallback when the first backup is also out of quota", async () => {
    const agy = failingAgent(`daily usage limit, resets at ${futureIso(5)}`);
    const opencode = failingAgent(`exceeded your current quota, resets at ${futureIso(8)}`);
    const codex = writingAgent();
    const { deps } = makeDeps({ agy, opencode, codex });
    const config = makeConfig({
      tester: {
        provider: "agy",
        model: "gemini-3-pro",
        fallback: { provider: "opencode", model: "o-fast", fallback: { provider: "codex", model: "gpt-5.4" } },
      },
    });

    const res = await runKjTest(config, deps);
    const logs = logged(logger, "info", "warn");

    expect(res).toMatchObject({ ok: true, card: CARD_ID, ranBy: "codex", red: "verified" });
    expect(agy.runTask).toHaveBeenCalledTimes(1);
    expect(opencode.runTask).toHaveBeenCalledTimes(1);
    expect(codex.runTask).toHaveBeenCalledTimes(1);
    expect(readContractFile().ranBy).toBe("codex");
    expect(logs).toContain("codex");
    expect(logs).toMatch(/quota|usage limit|rate.?limit|limit/i);
  });

  it("does not switch to the backup when the tester fails with an auth error instead of quota or rate limit", async () => {
    const agy = failingAgent("401 Unauthorized — authentication failed");
    const codex = writingAgent();
    const { deps } = makeDeps({ agy, codex });
    const config = makeConfig({
      tester: { provider: "agy", model: "gemini-3-pro", fallback: { provider: "codex", model: "gpt-5.4" } },
    });

    const res = await runKjTest(config, deps);

    expect(res.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(codex.runTask).not.toHaveBeenCalled();
    expect(existsSync(contractPath())).toBe(false);
  });

  it("runs a declared backup that is the coder and marks the contract", async () => {
    const agy = failingAgent(`You've hit your usage limit · resets at ${futureIso(6)}`);
    const claude = writingAgent();
    const codex = failingAgent(`daily usage limit, resets at ${futureIso(6)}`);
    const { deps } = makeDeps({ agy, claude, codex });
    const config = makeConfig({
      tester: {
        provider: "agy",
        model: "gemini-3-pro",
        fallback: { provider: "claude", model: "sonnet", fallback: { provider: "codex", model: "gpt-5.4" } },
      },
    });

    const res = await runKjTest(config, deps);
    const logs = logged(logger, "info", "warn", "error");

    expect(res).toMatchObject({ ok: true, card: CARD_ID, ranBy: "claude", red: "verified" });
    expect(claude.runTask).toHaveBeenCalledTimes(1);
    expect(codex.runTask).toHaveBeenCalledOnce();
    expect(codex.runTask.mock.invocationCallOrder[0]).toBeLessThan(claude.runTask.mock.invocationCallOrder[0]);
    expect(readContractFile().same_ai).toMatch(/claude.*coder/i);
    expect(logs).toContain("claude");
    expect(logs).toMatch(/coder/i);
    expect(logs).toMatch(/tester/i);
  });

  it("uses a coder backup even when it is the only declared backup", async () => {
    const resetAt = futureIso(6);
    const agy = failingAgent(`You've hit your usage limit · resets at ${resetAt}`);
    const codex = writingAgent();
    const { deps } = makeDeps({ agy, codex });
    const config = makeConfig({
      tester: { provider: "agy", model: "gemini-3-pro", fallback: { provider: "codex", model: "gpt-5.4" } },
    }, "codex");

    const res = await runKjTest(config, deps);
    const logs = logged(logger, "info", "warn", "error");

    expect(res).toMatchObject({ ok: true, ranBy: "codex" });
    expect(codex.runTask).toHaveBeenCalledOnce();
    expect(readContractFile().same_ai).toMatch(/codex.*coder/i);
    expect(logs).toMatch(/coder/i);
    expect(logs).toMatch(/tester/i);
  });

  it("allows a declared tester equal to the coder in single-agent mode and marks the contract", async () => {
    const claude = writingAgent();
    const { deps } = makeDeps({ claude });
    const config = { ...makeConfig({ tester: { provider: "claude" } }), panel: { single_agent: true } };
    const result = await runKjTest(config, deps);
    expect(result).toMatchObject({ ok: true, ranBy: "claude" });
    expect(claude.runTask).toHaveBeenCalledOnce();
    expect(readContractFile().same_ai).toMatch(/claude.*coder/i);
  });

  it("without roles.tester.fallback configured, stops on quota exhaustion, runs no other agent, and says when the quota resets", async () => {
    const resetAt = futureIso(5);
    const agyA = failingAgent(`You've hit your usage limit · resets at ${resetAt}`);
    const { deps: depsA } = makeDeps({ agy: agyA });
    const resA = await runKjTest(makeConfig({ tester: { provider: "agy", model: "gemini-3-pro" } }), depsA);

    expect(resA.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(depsA.createAgent.mock.calls.map((c) => c[0])).toEqual(["agy"]);
    expect(agyA.runTask).toHaveBeenCalledTimes(1);
    expect(resA.error).toContain(resetAt);
    expect(logged(logger, "error")).toContain(resetAt);
    expect(existsSync(contractPath())).toBe(false);

    logger = createNoopLoggerWithContext();
    process.exitCode = undefined;
    const resetText = "10:10pm (Europe/Madrid)";
    const agyB = failingAgent(`You've hit your session limit · resets ${resetText}`);
    const { deps: depsB } = makeDeps({ agy: agyB });
    const resB = await runKjTest(makeConfig({ solomon: { provider: "agy", model: "gemini-3-pro" } }), depsB);

    expect(resB.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(depsB.createAgent.mock.calls.map((c) => c[0])).toEqual(["agy"]);
    expect(agyB.runTask).toHaveBeenCalledTimes(1);
    expect(resB.error).toContain(resetText);
    expect(logged(logger, "error")).toContain(resetText);
    expect(existsSync(contractPath())).toBe(false);
  });
});
