// HU-5194: the child gets exactly the env kj builds, through the REAL runner (execa),
// not only the options handed to a fake one.

import { describe, it, expect, afterEach } from "vitest";
import { BaseAgent } from "../../src/agents/base-agent.js";
import { buildEnvironment, defaultEnvironment } from "../../src/infrastructure/environment.js";

const VAR = "SOME_SECRET_TEST_VAR";
const PRINT = `process.stdout.write(String(process.env.${VAR}))`;

const runChild = async (config) => {
  const agent = new BaseAgent("codex", config, console, defaultEnvironment);
  const res = await agent.runCommand(process.execPath, ["-e", PRINT], {});
  return res.stdout;
};

describe("agent subprocess env is exactly the built one", () => {
  afterEach(() => { delete process.env[VAR]; });

  it("a var outside the allowlist never reaches a real child", async () => {
    process.env[VAR] = "leak-me";
    expect(await runChild({})).toBe("undefined");
  });

  it("security.env_allowlist:false keeps the inherited env", async () => {
    process.env[VAR] = "leak-me";
    expect(await runChild({ security: { env_allowlist: false } })).toBe("leak-me");
  });

  it("passes extendEnv:false to the runner only when it filters", async () => {
    const seen = [];
    const runner = { run: (_c, _a, opts) => { seen.push(opts); return Promise.resolve({ exitCode: 0 }); } };
    await new BaseAgent("codex", {}, console, buildEnvironment({ runner })).runCommand("codex");
    await new BaseAgent("codex", { security: { env_allowlist: false } }, console, buildEnvironment({ runner })).runCommand("codex");
    expect(seen[0].extendEnv).toBe(false);
    expect(seen[1].extendEnv).toBeUndefined();
  });
});
