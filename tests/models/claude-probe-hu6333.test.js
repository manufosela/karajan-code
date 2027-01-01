import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";
import { candidates, makeProbe } from "../_helpers/claude-probe-hu6333.js";

let fixture;
afterEach(() => fixture?.cleanup());
const target = candidates(CLAUDE_NEWEST.opus)[0];

describe("HU-6333 Claude model probe", () => {
  it("asks for the next minor and both next major names for each family", () => {
    fixture = makeProbe();
    const result = fixture.run(["models", "probe"]);
    expect(result.status).toBe(0);
    expect(fixture.calls().map((line) => line.split("|")[0]).sort()).toEqual(Object.values(CLAUDE_NEWEST).flatMap(candidates).sort());
  });

  it("records a missing candidate and its date", () => {
    fixture = makeProbe();
    fixture.run(["models", "probe"]);
    expect(fixture.records()).toContain(target);
    expect(fixture.records()).toMatch(/(?:false|not.offered|unavailable|missing)/i);
    expect(fixture.records()).toContain(new Date().toISOString().slice(0, 10));
  });

  it("records a matching model as offered", () => {
    fixture = makeProbe("offered");
    fixture.run(["models", "probe"]);
    expect(fixture.records()).toContain(target);
    expect(fixture.records()).toMatch(/(?:true|offered|available)/i);
  });

  it("records a missing candidate when Claude writes its answer to stderr", () => {
    fixture = makeProbe("stderr-missing");
    fixture.run(["models", "probe"]);
    const record = JSON.parse(readFileSync(join(fixture.home, "claude-probe.json"), "utf8"));
    expect(record.models[target]?.offered).toBe(false);
  });

  it("records a matching model when Claude writes its answer to stderr", () => {
    fixture = makeProbe("stderr-offered");
    fixture.run(["models", "probe"]);
    const record = JSON.parse(readFileSync(join(fixture.home, "claude-probe.json"), "utf8"));
    expect(record.models[target]?.offered).toBe(true);
  });

  it("does not record a successful fallback as the candidate", () => {
    fixture = makeProbe("alias");
    fixture.run(["models", "probe"]);
    expect(fixture.records()).not.toContain(target);
    expect(fixture.records()).toContain(candidates(CLAUDE_NEWEST.sonnet)[0]);
  });

  it.each(["network", "auth", "quota", "invalid"])("ignores %s and records the other candidates silently", (mode) => {
    fixture = makeProbe(mode);
    const result = fixture.run(["models", "probe"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(fixture.records()).not.toContain(target);
    expect(fixture.records()).toContain(candidates(CLAUDE_NEWEST.sonnet)[0]);
  });

  it("continues from a previously offered model", () => {
    fixture = makeProbe("offered");
    fixture.run(["models", "probe"]);
    const before = fixture.calls().length;
    fixture.run(["models", "probe"]);
    const models = fixture.calls().slice(before).map((line) => line.split("|")[0]);
    expect(models).toEqual(expect.arrayContaining(candidates(target)));
    expect(models).not.toContain(target);
  });

  it("isolates Claude from the project, nested session, tools and MCP servers", () => {
    fixture = makeProbe();
    fixture.run(["models", "probe"]);
    expect(fixture.calls().length).toBeGreaterThan(0);
    for (const call of fixture.calls()) {
      const [, cwd, session, args, stdin] = call.split("|");
      expect(cwd).not.toBe(fixture.root);
      expect(stdin).toBe("closed");
      expect(session).toBe("unset");
      expect(args).toMatch(/--tools(?:\s+|=)(?:''|""|none)/i);
      expect(args).toMatch(/--strict-mcp-config/);
      expect(args).toMatch(/--no-session-persistence/);
    }
  });
});
