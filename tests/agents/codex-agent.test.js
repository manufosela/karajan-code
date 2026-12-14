import { describe, expect, it, vi, beforeEach } from "vitest";
import { createNoopLogger } from "../_fixtures/loggers.js";
import { baseAgentConfig } from "../_fixtures/agents.js";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/agents/resolve-bin.js", () => ({
  resolveBin: vi.fn((name) => `/usr/local/bin/${name}`)
}));

const baseConfig = baseAgentConfig();
const logger = createNoopLogger();

describe("CodexAgent", () => {
  let runCommand;
  let CodexAgent;

  beforeEach(async () => {
    vi.resetAllMocks();
    ({ runCommand } = await import("../../src/utils/process.js"));
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "done", stderr: "" });
    ({ CodexAgent } = await import("../../src/agents/codex-agent.js"));
  });

  // merged-from: 3 buildArgs tests collapsed into one assertion bundle.
  describe("buildArgs — exec command structure", () => {
    it("exec subcommand, '-' tail, prompt via stdin input", async () => {
      const agent = new CodexAgent("codex", baseConfig, logger);
      await agent.runTask({ prompt: "implement feature", role: "coder" });

      const [, args, opts] = runCommand.mock.calls[0];
      expect(args[0]).toBe("exec");
      expect(args[args.length - 1]).toBe("-");
      expect(opts.input).toBe("implement feature");
    });
  });

  // HU-5414: the result names the model it ran on, for the usage record.
  describe("model in the result", () => {
    it("names the model passed, else the one codex's stderr banner says, else null", async () => {
      const withModel = { ...baseConfig, roles: { ...baseConfig.roles, reviewer: { provider: "codex", model: "gpt-6.2-sol" } } };
      expect((await new CodexAgent("codex", withModel, logger).reviewTask({ prompt: "t", role: "reviewer" })).model).toBe("gpt-6.2-sol");
      runCommand.mockResolvedValue({ exitCode: 0, stdout: "done", stderr: "--------\nmodel: gpt-6.1-terra\nprovider: openai\n" });
      expect((await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" })).model).toBe("gpt-6.1-terra");
      runCommand.mockResolvedValue({ exitCode: 0, stdout: "done", stderr: "" });
      expect((await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" })).model).toBeNull();
    });
  });

  // KJC-BUG-0143 (campo, issue #1471): codex exec >= 0.146 no acepta
  // --full-auto — el flag moderno de auto-aprobación para un coder que
  // escribe es --sandbox workspace-write; --full-auto queda como retry
  // para CLIs antiguos.
  describe("auto-approve flag (--sandbox workspace-write)", () => {
    it.each([
      ["coder, auto_approve=true",  { coder_options: { auto_approve: true } },  "runTask",    true],
      ["coder, auto_approve=false", { coder_options: { auto_approve: false } }, "runTask",    false],
      ["reviewer w/ coder auto",    { coder_options: { auto_approve: true } },  "reviewTask", "read-only"],
      ["reviewer, no coder opts",   {},                                          "reviewTask", "read-only"],
      ["coder_options missing",     {},                                          "runTask",    false]
    ])("%s → flag=%s", async (_n, override, method, expected) => {
      const config = { ...baseConfig, ...override };
      const agent = new CodexAgent("codex", config, logger);
      await agent[method]({ prompt: "t", role: method === "runTask" ? "coder" : "reviewer" });

      const args = runCommand.mock.calls[0][1];
      expect(args).not.toContain("--full-auto");
      if (expected) {
        expect(args).toContain("--sandbox");
        expect(args[args.indexOf("--sandbox") + 1]).toBe(expected === true ? "workspace-write" : expected);
      } else {
        expect(args).not.toContain("--sandbox");
      }
    });

    it("retries with legacy --full-auto when the CLI rejects --sandbox (codex antiguo)", async () => {
      const config = { ...baseConfig, coder_options: { auto_approve: true } };
      runCommand
        .mockResolvedValueOnce({ exitCode: 2, stdout: "", stderr: "error: unexpected argument '--sandbox' found" })
        .mockResolvedValueOnce({ exitCode: 0, stdout: "done", stderr: "" });

      const result = await new CodexAgent("codex", config, logger).runTask({ prompt: "t", role: "coder" });

      expect(result.ok).toBe(true);
      expect(runCommand).toHaveBeenCalledTimes(2);
      const retryArgs = runCommand.mock.calls[1][1];
      expect(retryArgs).toContain("--full-auto");
      expect(retryArgs).not.toContain("--sandbox");
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("--full-auto"));
    });

    it.each([["reviewer", {}], ["notebook-coder", { coder_options: { auto_approve: true } }], ["solomon", { coder_options: { auto_approve: true } }]])("reviewTask as %s runs only under --sandbox read-only, never workspace-write: an old CLI without it fails clearly, never retried (HU-5195, HU-5699)", async (role, override) => {
      runCommand.mockResolvedValue({ exitCode: 2, stdout: "", stderr: "error: unexpected argument '--sandbox' found" });
      const result = await new CodexAgent("codex", { ...baseConfig, ...override }, logger).reviewTask({ prompt: "t", role });
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/--sandbox read-only, which a review requires: update the codex CLI/) });
      expect(runCommand.mock.calls.map(([, args]) => args)).toEqual([["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-"]]);
    });

    it("does NOT retry on unrelated errors or when the flag was never sent", async () => {
      const config = { ...baseConfig, coder_options: { auto_approve: true } };
      runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "connection timeout" });
      const unrelated = await new CodexAgent("codex", config, logger).runTask({ prompt: "t", role: "coder" });
      expect(unrelated.ok).toBe(false);
      expect(runCommand).toHaveBeenCalledTimes(1);

      runCommand.mockClear();
      runCommand.mockResolvedValue({ exitCode: 2, stdout: "", stderr: "error: unexpected argument '--sandbox' found" });
      const noFlag = await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" });
      expect(noFlag.ok).toBe(false);
      expect(runCommand).toHaveBeenCalledTimes(1);
    });
  });

  // merged-from: 3 exit-code tests (success, non-zero, killed-143).
  describe("exit code handling", () => {
    it.each([
      [0,   "success", "",              { ok: true,  output: "success", error: "" }],
      [1,   "",        "command failed", { ok: false, output: "",        error: "command failed" }],
      [143, "partial", "killed",        { ok: false, output: "partial", error: "killed" }]
    ])("exit=%i → ok=%s", async (exitCode, stdout, stderr, expected) => {
      runCommand.mockResolvedValue({ exitCode, stdout, stderr });
      const result = await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" });
      expect(result.ok).toBe(expected.ok);
      expect(result.output).toBe(expected.output);
      expect(result.error).toBe(expected.error);
      expect(result.exitCode).toBe(exitCode);
    });
  });

  // merged-from: 3 model-config tests (coder/reviewer/none).
  describe("model configuration", () => {
    const cfg = (role, model) => ({ ...baseConfig, roles: { coder: {}, reviewer: {}, [role]: { model } } });
    it.each([
      ["coder",    "runTask",    "o3"],
      ["reviewer", "reviewTask", "o4-mini"]
    ])("%s configures --model %s", async (role, method, model) => {
      const agent = new CodexAgent("codex", cfg(role, model), logger);
      await agent[method]({ prompt: "t", role });

      const args = runCommand.mock.calls[0][1];
      expect(args).toContain("--model");
      expect(args).toContain(model);
    });

    it("omits --model when no model is configured", async () => {
      await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" });
      expect(runCommand.mock.calls[0][1]).not.toContain("--model");
    });
  });

  describe("reviewTask structure", () => {
    it("uses exec subcommand with stdin and forwards stdout/stderr", async () => {
      runCommand.mockResolvedValue({ exitCode: 0, stdout: "review result", stderr: "warnings" });
      const result = await new CodexAgent("codex", baseConfig, logger).reviewTask({ prompt: "review code", role: "reviewer" });

      const [, args, opts] = runCommand.mock.calls[0];
      expect(args[0]).toBe("exec");
      expect(args[args.length - 1]).toBe("-");
      expect(opts.input).toBe("review code");
      expect(result.output).toBe("review result");
      expect(result.error).toBe("warnings");
    });
  });

  it("passes onOutput, silenceTimeoutMs, and timeout to runCommand", async () => {
    const onOutput = vi.fn();
    await new CodexAgent("codex", baseConfig, logger).runTask({
      prompt: "t", role: "coder", onOutput, silenceTimeoutMs: 20000, timeoutMs: 60000
    });

    const opts = runCommand.mock.calls[0][2];
    expect(opts.onOutput).toBe(onOutput);
    expect(opts.silenceTimeoutMs).toBe(20000);
    expect(opts.timeout).toBe(60000);
  });

  // KJC-TSK-0859: el agente ya NO sustituye el modelo por su cuenta. Lo hacia
  // en silencio (devolvia el segundo intento como si nada) y por delante de la
  // cadena que el usuario habia declarado, asi que su eleccion no se usaba
  // nunca. Ahora devuelve el fallo y el brain aplica la cadena declarada.
  describe("model-not-supported: el fallo se devuelve, no se disimula", () => {
    const NOT_SUPPORTED = "The 'X' model is not supported when using Codex with a ChatGPT account.";

    it.each([
      ["runTask", "coder", { coder: { model: "o4-mini" }, reviewer: {} }, "o4-mini"],
      ["reviewTask", "reviewer", { coder: {}, reviewer: { model: "o3" } }, "o3"],
    ])("%s: un solo intento, con el modelo fijado y el error intacto", async (method, role, roles, model) => {
      const config = { ...baseConfig, roles };
      runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: NOT_SUPPORTED.replace("X", model) });

      const result = await new CodexAgent("codex", config, logger)[method]({ prompt: "t", role });

      expect(result.ok).toBe(false);
      expect(runCommand).toHaveBeenCalledTimes(1);
      expect(runCommand.mock.calls[0][1]).toContain(model);
      // El texto llega entero: es lo que el clasificador del brain lee.
      expect(result.error).toContain("is not supported");
    });

    it.each([
      ["unrelated error",     { ...baseConfig, roles: { coder: { model: "o4-mini" }, reviewer: {} } }, "connection timeout"],
      ["no custom model set", baseConfig,                                                              "model is not supported"]
    ])("does NOT retry: %s", async (_n, config, stderr) => {
      runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr });
      const result = await new CodexAgent("codex", config, logger).runTask({ prompt: "t", role: "coder" });

      expect(result.ok).toBe(false);
      expect(runCommand).toHaveBeenCalledTimes(1);
    });
  });

  // merged-from: 5 token-extraction tests collapsed into a single it.each
  // covering: comma sep, no commas, missing footer, reviewTask, very large.
  describe("token usage extraction", () => {
    it.each([
      ["with commas",        "runTask",    "some output\ntokens used\n9,512\n",  { tokens_in: 0, tokens_out: 9512 }],
      ["without commas",     "runTask",    "done\ntokens used\n512\n",            { tokens_in: 0, tokens_out: 512 }],
      ["no token footer",    "runTask",    "just regular output",                 { tokens_in: undefined, tokens_out: undefined }],
      ["reviewTask path",    "reviewTask", "review done\ntokens used\n15,000\n",  { tokens_in: 0, tokens_out: 15000 }],
      ["large with commas",  "runTask",    "output\ntokens used\n1,234,567\n",    { tokens_in: 0, tokens_out: 1234567 }]
    ])("%s", async (_n, method, stdout, expected) => {
      runCommand.mockResolvedValue({ exitCode: 0, stdout, stderr: "" });
      const role = method === "runTask" ? "coder" : "reviewer";
      const result = await new CodexAgent("codex", baseConfig, logger)[method]({ prompt: "t", role });

      expect(result.ok).toBe(true);
      expect(result.tokens_in).toBe(expected.tokens_in);
      expect(result.tokens_out).toBe(expected.tokens_out);
    });
  });

  // Φ0-B — Phase 0 cache metrics: OpenAI Chat Completions API exposes
  // `usage.prompt_tokens_details.cached_tokens` for prompt-cache hits.
  // We parse this when present, fall back to 0 when missing, and stay
  // robust against malformed JSON lines mixed in stdout.
  describe("cached_tokens extraction from OpenAI usage JSON", () => {
    it.each([
      ["with cached_tokens", `pre\n{"usage":{"prompt_tokens":2000,"completion_tokens":300,"prompt_tokens_details":{"cached_tokens":1500}}}\npost`,
        { tokens_in: 2000, tokens_out: 300, cached_tokens: 1500 }],
      ["usage without prompt_tokens_details", `{"usage":{"prompt_tokens":500,"completion_tokens":120}}`,
        { tokens_in: 500, tokens_out: 120, cached_tokens: 0 }],
      ["bare object (no `usage` wrapper)", `{"prompt_tokens":100,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":40}}`,
        { tokens_in: 100, tokens_out: 50, cached_tokens: 40 }],
      ["malformed JSON falls back to legacy regex",
        `not-json {"usage": broken\ntokens used\n4,096\n`,
        { tokens_in: 0, tokens_out: 4096, cached_tokens: 0 }]
    ])("%s", async (_n, stdout, expected) => {
      runCommand.mockResolvedValue({ exitCode: 0, stdout, stderr: "" });
      const result = await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" });

      expect(result.ok).toBe(true);
      expect(result.tokens_in).toBe(expected.tokens_in);
      expect(result.tokens_out).toBe(expected.tokens_out);
      expect(result.cached_tokens).toBe(expected.cached_tokens);
    });

    it("returns undefined cached_tokens when no usage data at all", async () => {
      runCommand.mockResolvedValue({ exitCode: 0, stdout: "just regular output", stderr: "" });
      const result = await new CodexAgent("codex", baseConfig, logger).runTask({ prompt: "t", role: "coder" });
      expect(result.cached_tokens).toBeUndefined();
    });
  });
});
