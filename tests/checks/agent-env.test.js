// HU-5272: kj doctor names the variables an agent would not receive.

import { describe, it, expect } from "vitest";
import { createAgentEnvCheck, droppedAgentVars, panelAgents } from "../../src/checks/agent-env.js";

const ENV = { PATH: "/bin", [["NPM", "TOKEN"].join("_")]: "first-value", [["LINEAR", "API", "KEY"].join("_")]: "other-value" };
const PANEL = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy" } } };

describe("agent-env doctor check", () => {
  it("judges the allowlist of the given agent", () => {
    const env = { PATH: "/bin", AWS_REGION: "eu" };
    expect(droppedAgentVars(env, [], "opencode")).toEqual([]);
    expect(droppedAgentVars(env, [], "codex")).toEqual(["AWS_REGION"]);
  });

  it("lists dropped names, sorted", () => {
    expect(droppedAgentVars(ENV)).toEqual(["LINEAR_API_KEY", "NPM_TOKEN"]);
  });

  it("names without values, info level, never fails", async () => {
    const res = await createAgentEnvCheck({ env: ENV }).detect({ config: PANEL });
    expect(res).toMatchObject({ ok: true, severity: "info" });
    expect(res.detail).toContain("NPM_TOKEN");
    expect(res.detail).toContain("security.env_passthrough");
    expect(res.detail).not.toContain("first-value");
    expect(res.detail).not.toContain("other-value");
  });

  it("honours env_passthrough", async () => {
    const res = await createAgentEnvCheck({ env: ENV }).detect({ config: { roles: { coder: { provider: "codex" } }, security: { env_passthrough: ["NPM_*"] } } });
    expect(res.detail).toMatch(/^not passed to agents: codex: LINEAR_API_KEY /);
  });

  it("says when nothing is dropped and when the allowlist is off", async () => {
    const all = await createAgentEnvCheck({ env: { PATH: "/bin" } }).detect({ config: PANEL });
    expect(all.detail).toMatch(/every variable/);
    const off = await createAgentEnvCheck({ env: ENV }).detect({ config: { security: { env_allowlist: false } } });
    expect(off).toMatchObject({ ok: true, severity: "info" });
    expect(off.detail).not.toContain("NPM_TOKEN");
  });

  it("reads the panel agents of coder, reviewer and solomon, without duplicates", () => {
    expect(panelAgents(PANEL)).toEqual(["claude", "codex", "agy"]);
    expect(panelAgents({ roles: { coder: { provider: "codex" }, reviewer: { provider: "codex" } } })).toEqual(["codex"]);
  });

  it("reports a variable only for the agents that would not receive it, grouped by agent", async () => {
    const env = { PATH: "/bin", NPM_TOKEN: "x", AWS_REGION: "eu", GITHUB_TOKEN: "y" };
    const config = { roles: { coder: { provider: "opencode" }, reviewer: { provider: "codex" } } };
    const res = await createAgentEnvCheck({ env }).detect({ config });
    expect(res.detail).toBe(
      "not passed to agents: opencode: NPM_TOKEN; codex: AWS_REGION, GITHUB_TOKEN, NPM_TOKEN (add one with security.env_passthrough)",
    );
  });

  it("says when no panel agent is configured", async () => {
    const res = await createAgentEnvCheck({ env: ENV }).detect({ config: {} });
    expect(res).toMatchObject({ ok: true, severity: "info" });
    expect(res.detail).toMatch(/no panel agent/);
  });
});
