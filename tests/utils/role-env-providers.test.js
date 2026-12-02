// HU-5272: agents keep what their login and their providers need.

import { describe, it, expect } from "vitest";
import { buildAgentEnv, LOCATOR_VARS, MULTI_PROVIDER_PREFIXES } from "../../src/utils/role-env.js";

const AGENTS = ["claude", "codex", "gemini", "agy", "opencode", "aider", "copilot", "kimi", "qwen"];
const keys = (base, agent) => Object.keys(buildAgentEnv(base, { agent })).sort();

describe("HU-5272 agent env", () => {
  it("passes the keyring socket and the other local handles", () => {
    const names = ["DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "GPG_AGENT_INFO", "SQUEEZR_PORT", "GIT_EDITOR"];
    for (const n of names) expect(LOCATOR_VARS).toContain(n);
    const base = Object.fromEntries(names.map((n) => [n, "x"]));
    expect(keys(base, "opencode")).toEqual([...names].sort());
  });

  it("matches provider prefixes case-insensitively", () => {
    expect(keys({ openai_base_url: "u", anthropic_model: "m" }, "codex")).toEqual(["anthropic_model", "openai_base_url"]);
  });

  it("keeps system prefixes case-sensitive", () => {
    expect(keys({ NPM_TOKEN: "t", npm_config_cache: "c" }, "claude")).toEqual(["npm_config_cache"]);
  });

  it("gives multi-model hosts their provider families", () => {
    const base = { AWS_REGION: "r", azure_api_key: "a", GROQ_API_KEY: "g", HUGGINGFACE_API_KEY: "h", VERTEX_LOCATION: "v" };
    for (const agent of ["opencode", "aider", "qwen"]) expect(keys(base, agent)).toEqual(Object.keys(base).sort());
    for (const p of ["AWS_", "MISTRAL_", "XAI_", "OLLAMA_", "LMSTUDIO_", "HF_"]) expect(MULTI_PROVIDER_PREFIXES).toContain(p);
  });

  it("keeps those families away from single-family CLIs and unnamed agents", () => {
    const base = { AWS_SECRET_ACCESS_KEY: "s", GROQ_API_KEY: "g" };
    for (const agent of ["claude", "codex", "gemini", "agy", null]) expect(keys(base, agent)).toEqual([]);
  });

  it("gives opencode GITHUB_TOKEN and COPILOT_ only; copilot keeps its GH vars", () => {
    const base = { GITHUB_TOKEN: "t", COPILOT_TOKEN: "c", GH_TOKEN: "g" };
    expect(keys(base, "opencode")).toEqual(["COPILOT_TOKEN", "GITHUB_TOKEN"]);
    expect(keys(base, "aider")).toEqual([]);
    expect(keys(base, "copilot")).toEqual(["GH_TOKEN", "GITHUB_TOKEN"]);
  });

  it("drops secrets no agent uses, for every agent", () => {
    const base = { NPM_TOKEN: "n", LINEAR_API_KEY: "l", DATABASE_URL: "d" };
    for (const agent of AGENTS) expect(keys(base, agent)).toEqual([]);
  });
});
