// HU-5662: a person in their own terminal can run `kj agents set solomon <provider> --global`
// for claude, codex, copilot, gemini, opencode and agy without kj mistaking its own command line
// for an agent ancestor; an actual agent ancestor is still refused and named instead of kj.
import { beforeEach, describe, expect, it, vi } from "vitest";

const PROVIDERS = ["claude", "codex", "copilot", "gemini", "opencode", "agy"];

vi.mock("../../src/utils/agent-detect.js", () => ({
  checkBinary: vi.fn(async () => ({ ok: false })),
  KNOWN_AGENTS: [
    { name: "claude" },
    { name: "codex" },
    { name: "copilot" },
    { name: "gemini" },
    { name: "opencode" },
    { name: "agy" },
  ],
}));
vi.mock("../../src/session/runtime-overrides.js", () => ({
  setRuntimeOverride: vi.fn(),
  getRuntimeOverrides: vi.fn(() => ({})),
  clearRuntimeOverrides: vi.fn(),
}));
vi.mock("../../src/config.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadGlobalConfigFile: vi.fn(async () => ({})),
    writeConfig: vi.fn(),
    getConfigPath: vi.fn(() => "/home/user/.karajan/kj.config.yml"),
    loadProjectConfig: vi.fn(async () => ({})),
    getProjectConfigPath: vi.fn(() => "/project/.karajan/kj.config.yml"),
    resolveRole: vi.fn(() => ({ provider: "claude", model: null })),
  };
});

const { setAgent } = await import("../../src/commands/agents.js");
const { writeConfig } = await import("../../src/config.js");

const phone = {
  enrolled: () => true,
  request: async () => ({ ok: true, block: { signer: "MARKER_SIGNER_HU5662", signature: "MARKER_SIG_HU5662" } }),
};

describe("kj agents set ignores kj's own command line (HU-5662)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lets a person assign claude, codex, copilot, gemini, opencode or agy with --global", async () => {
    for (const provider of PROVIDERS) {
      const chain = {
        400: { ppid: 350, cmd: `node /usr/local/bin/kj agents set solomon ${provider} --global` },
        350: { ppid: 1, cmd: "bash" },
      };
      const deps = {
        env: {},
        tty: true,
        ancestry: { pid: 400, platform: "linux", readProc: (pid) => chain[pid] ?? { ppid: 1, cmd: "init" } },
        confirm: (nonce) => nonce,
        phone,
      };
      const result = await setAgent("solomon", provider, { global: true, deps });
      expect(result).toMatchObject({ role: "solomon", provider, scope: "global" });
    }
    expect(writeConfig).toHaveBeenCalledTimes(PROVIDERS.length);
  });

  it("still refuses when an agent ancestor launched kj agents set, naming the ancestor and never kj", async () => {
    const chain = {
      400: { ppid: 350, cmd: "node /usr/local/bin/kj agents set solomon agy --global" },
      350: { ppid: 1, cmd: "claude --session" },
    };
    const deps = {
      env: {},
      tty: true,
      ancestry: { pid: 400, platform: "linux", readProc: (pid) => chain[pid] ?? { ppid: 1, cmd: "init" } },
      confirm: (nonce) => nonce,
      phone,
    };
    let thrown = null;
    try { await setAgent("solomon", "agy", { global: true, deps }); } catch (err) { thrown = err; }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).toMatch(/desciende de un agente \(claude --session\)/);
    expect(thrown.message).not.toContain("solomon agy --global");
    expect(writeConfig).not.toHaveBeenCalled();
  });
});
