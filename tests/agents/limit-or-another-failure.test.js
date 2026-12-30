import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseAgent } from "../../src/agents/base-agent.js";
import { CodexAgent } from "../../src/agents/codex-agent.js";
import { listDeadModels } from "../../src/agents/dead-models.js";
import { addAccount, assignAccounts } from "../../src/accounts/store.js";
import { AccountsExhaustedError, exhaustedUntil } from "../../src/accounts/exhausted.js";
import { projectKey } from "../../src/accounts/project-key.js";
import { withKarajanHome } from "../../src/utils/paths.js";

const BANNER = "OpenAI Codex v0.114.0 (research preview)\n--------\nworkdir: /tmp/repo\nmodel: MARKER-model\n--------";
const RETIRED_ERR = 'ERROR: {"error":{"message":"The \'MARKER-model\' model is not supported when using Codex with a ChatGPT account."}}';

let home;
let login;
let login2;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-home-"));
  login = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-login-"));
  login2 = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6290-login2-"));
  vi.stubEnv("KARAJAN_HOME", home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(login, { recursive: true, force: true });
  fs.rmSync(login2, { recursive: true, force: true });
});

const readExhausted = () => {
  const file = path.join(home, "exhausted.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
};

const setup = (provider, results) => {
  addAccount({ id: "a", provider, dir: login }, { home });
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const run = vi.fn(async () => results.shift());
  return { logger, run };
};

describe("BaseAgent / CodexAgent limit vs other failures (HU-6290)", () => {
  it("does not retire a model for an echoed invalid model error before an unprefixed failure (HU-6306)", async () => {
    const prompt = "ERROR: invalid model";
    const stderr = `${BANNER}\nuser\n${prompt}\nstream disconnected: invalid schema`;
    const { logger, run } = setup("codex", [{ exitCode: 1, stdout: "", stderr }]);
    const config = { roles: { reviewer: { provider: "codex", model: "MARKER-model" } } };
    const agent = new CodexAgent("codex", config, logger, { runner: { run } });

    const result = await withKarajanHome(home, () => agent.reviewTask({ prompt, role: "reviewer" }));

    expect(result.ok).toBe(false);
    expect(listDeadModels()).toEqual([]);
    expect(exhaustedUntil("a", { home })).toBeNull();
  });

  it.each([
    ["rate limit, HTTP 429 and throttling only appear in codex's echoed prompt", `${BANNER}\nuser\nFix rate limit handling for HTTP 429 and throttling.\nmcp startup: no servers\nERROR: stream disconnected: invalid schema`],
    ["rate limit, HTTP 429 and throttling appear in a file codex printed while working", `${BANNER}\nuser\nInspect the detector file.\ncodex\nexec\n/bin/bash -lc 'cat src/utils/rate-limit-detector.js' succeeded in 10ms:\n// handles rate limit, HTTP 429 and throttling\nERROR: stream disconnected: invalid schema`],
    ["the prompt ends with a real limit message but the call fails for another reason", `${BANNER}\nuser\nCard notes:\nYou've hit your usage limit. Try again at 2099-01-01T00:00:00Z\nERROR: stream disconnected: invalid schema`],
  ])("does not hold an account when %s", async (_label, stderr) => {
    const { logger, run } = setup("codex", [{ exitCode: 1, stdout: "", stderr }]);
    const agent = new BaseAgent("codex", {}, logger, { runner: { run } });

    const res = await withKarajanHome(home, () => agent.runCommand("codex", ["exec", "-"], { env: { PATH: "/bin" } }));

    expect(res).toEqual({ exitCode: 1, stdout: "", stderr });
    expect(exhaustedUntil("a", { home })).toBeNull();
    expect(readExhausted()).toEqual({});
    expect(logger.warn).not.toHaveBeenCalledWith(expect.stringMatching(/hit its limit/i));
  });

  it.each([
    ["with a registered account", true],
    ["with no account registered in kj", false],
  ])("records a retired model without retrying or holding an account, warns once, and drops --model on the next call (%s)", async (_label, withAccount) => {
    const stderr = `${BANNER}\nuser\nReview this diff\n${RETIRED_ERR}`;
    if (withAccount) addAccount({ id: "a", provider: "codex", dir: login }, { home });
    const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const run = vi.fn()
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "MARKER_REVIEW_OK", stderr: "" });
    const config = { roles: { reviewer: { provider: "codex", model: "MARKER-model" } } };
    const agent = new CodexAgent("codex", config, logger, { runner: { run } });

    const first = await withKarajanHome(home, () => agent.reviewTask({ prompt: "Review this diff", role: "reviewer" }));

    expect(first.ok).toBe(false);
    expect(first.error).toBe(stderr);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1]).toContain("--model");
    expect(run.mock.calls[0][1]).toContain("MARKER-model");
    expect(exhaustedUntil("a", { home })).toBeNull();
    expect(readExhausted()).toEqual({});
    expect(listDeadModels()).toEqual([expect.objectContaining({ provider: "codex", model: "MARKER-model" })]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/MARKER-model/);
    expect(logger.warn.mock.calls[0][0]).toMatch(/codex/i);
    expect(logger.warn.mock.calls[0][0]).toMatch(/roles\.reviewer\.model/);

    const second = await withKarajanHome(home, () => agent.reviewTask({ prompt: "Review this diff", role: "reviewer" }));

    expect(second.ok).toBe(true);
    expect(second.output).toBe("MARKER_REVIEW_OK");
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][1]).not.toContain("--model");
  });

  it("holds codex account until reset on a real usage limit even after a long echoed prompt", async () => {
    const stderr = `${BANNER}\nuser\n${"line\n".repeat(120)}ERROR: You've hit your usage limit. Try again at 2099-01-01T00:00:00Z`;
    const { logger, run } = setup("codex", [{ exitCode: 1, stdout: "", stderr }]);
    const agent = new BaseAgent("codex", {}, logger, { runner: { run } });

    await expect(withKarajanHome(home, () => agent.runCommand("codex", ["exec", "-"], { env: { PATH: "/bin" } }))).rejects.toBeInstanceOf(AccountsExhaustedError);
    expect(exhaustedUntil("a", { home })).toEqual(new Date("2099-01-01T00:00:00.000Z"));
  });

  it("holds claude account until reset on stdout session limit and hands over to the next account", async () => {
    const { logger, run } = setup("claude", [
      { exitCode: 1, stdout: "You've hit your session limit · resets 10pm (Europe/Madrid)", stderr: "" },
      { exitCode: 0, stdout: "MARKER_NEXT_ACCOUNT_OK", stderr: "" },
    ]);
    addAccount({ id: "b", provider: "claude", dir: login2 }, { home });
    assignAccounts(projectKey(process.cwd()), "claude", ["a", "b"], { home });
    const agent = new BaseAgent("claude", {}, logger, { runner: { run } });

    const res = await withKarajanHome(home, () => agent.runCommand("claude", ["-p"], { env: { PATH: "/bin" } }));

    expect(res.stdout).toBe("MARKER_NEXT_ACCOUNT_OK");
    expect(exhaustedUntil("a", { home })).toBeInstanceOf(Date);
    expect(run.mock.calls.map((c) => c[2].env.CLAUDE_CONFIG_DIR)).toEqual([login, login2]);
  });

  it("holds the account on a plain 429 Too Many Requests error", async () => {
    const { logger, run } = setup("codex", [{ exitCode: 1, stdout: "", stderr: "429 Too Many Requests" }]);
    const agent = new BaseAgent("codex", {}, logger, { runner: { run } });

    await expect(withKarajanHome(home, () => agent.runCommand("codex", ["exec", "-"], { env: { PATH: "/bin" } }))).rejects.toBeInstanceOf(AccountsExhaustedError);
    expect(exhaustedUntil("a", { home })).toBeInstanceOf(Date);
  });
});
