import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidates, probeClaudeModels, readAnswer, startClaudeProbe } from "../../src/models/claude-probe.js";
import { CLAUDE_NEWEST } from "../_helpers/claude-newest.js";

vi.mock("../../src/agents/resolve-bin.js", () => ({ resolveBin: () => "/nonexistent-hu6333/claude" }));

const homes = [];
const home = () => { const dir = mkdtempSync(join(tmpdir(), "kj-probe-exports-")); homes.push(dir); return dir; };
const records = (dir) => JSON.parse(readFileSync(join(dir, "claude-probe.json"), "utf8")).models;
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("HU-6333 probe exports", () => {
  it("readAnswer accepts only a matching model or the specific unavailable error", () => {
    const model = "claude-opus-5-7";
    expect(readAnswer(JSON.stringify({ is_error: false, modelUsage: { [model]: {} } }), model)).toBe(true);
    expect(readAnswer(JSON.stringify({ is_error: false, modelUsage: { "claude-opus-5-6": {} } }), model)).toBeNull();
    expect(readAnswer(JSON.stringify({ is_error: true, result: "It may not exist or you may not have access to it" }), model)).toBe(false);
    expect(readAnswer(JSON.stringify({ is_error: true, result: "MARKER_QUOTA_HU6333" }), model)).toBeNull();
    expect(readAnswer("MARKER_INVALID_HU6333", model)).toBeNull();
  });

  it.each([
    ["offered", { is_error: false, modelUsage: { "claude-opus-5-7": {} } }, true],
    ["not offered", { is_error: true, result: "It may not exist or you may not have access to it" }, false],
  ])("reads a multiline JSON answer when the model is %s", (_label, answer, expected) => {
    expect(readAnswer(JSON.stringify(answer, null, 2), "claude-opus-5-7")).toBe(expected);
  });

  it.each([
    ["offered", { is_error: false, modelUsage: { "claude-opus-5-7": {} } }, true],
    ["not offered", { is_error: true, result: "It may not exist or you may not have access to it" }, false],
  ])("reads the final verbose event when the model is %s", (_label, answer, expected) => {
    const output = JSON.stringify([{ type: "system", message: "MARKER_EVENT_HU6333" }, answer]);
    expect(readAnswer(output, "claude-opus-5-7")).toBe(expected);
  });

  it.each([
    ["offered", { is_error: false, modelUsage: { "claude-opus-5-7": {} } }, true],
    ["not offered", { is_error: true, result: "It may not exist or you may not have access to it" }, false],
  ])("reads an answer after a diagnostic line when the model is %s", (_label, answer, expected) => {
    const output = `[claude-code:unrecognized_model] MARKER_DIAGNOSTIC_HU6333\n${JSON.stringify(answer)}`;
    expect(readAnswer(output, "claude-opus-5-7")).toBe(expected);
  });

  it("probeClaudeModels records definitive answers with their date and skips unknown answers", async () => {
    const dir = home();
    const [offered, missing, unknown] = candidates();
    const ask = vi.fn(async (model) => model === offered ? true : model === missing ? false : null);
    await probeClaudeModels({ home: dir, now: Date.UTC(2026, 11, 30), ask });
    expect(records(dir)).toEqual({ [offered]: { offered: true, date: "2026-12-30" }, [missing]: { offered: false, date: "2026-12-30" } });
    expect(ask).toHaveBeenCalledWith(unknown, expect.any(String));
  });

  it("probeClaudeModels continues silently after a candidate request fails", async () => {
    const dir = home();
    const [failed, next] = candidates();
    const ask = vi.fn(async (model) => { if (model === failed) throw new Error("MARKER_NETWORK_HU6333"); return model === next ? false : null; });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(probeClaudeModels({ home: dir, ask })).resolves.toBeUndefined();
    expect(records(dir)).toEqual({ [next]: expect.objectContaining({ offered: false }) });
    expect(error).not.toHaveBeenCalled();
  });

  it("ignores a missing Claude executable silently", async () => {
    const dir = home();
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(probeClaudeModels({ home: dir })).resolves.toBeUndefined();
    expect(existsSync(join(dir, "claude-probe.json"))).toBe(false);
    expect(output).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("starts a single executable with only the probe command arguments", () => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawnFn = vi.fn(() => child);
    startClaudeProbe({ home: home(), env: {}, argv: ["kj", "/tmp/kj.js"], sea: true, spawnFn });
    expect(spawnFn).toHaveBeenCalledWith(process.execPath, ["models", "probe"], expect.objectContaining({ detached: true, stdio: "ignore" }));
  });

  it("does not start a probe under Vitest", () => {
    const spawnFn = vi.fn();
    startClaudeProbe({ home: home(), env: { VITEST: "true" }, argv: ["node", "/tmp/kj.js"], spawnFn });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it("probeClaudeModels advances from the newest recorded offered model", async () => {
    const dir = home();
    const next = candidates().find((id) => id.startsWith("claude-opus-") && id.split("-").length === 4);
    writeFileSync(join(dir, "claude-probe.json"), JSON.stringify({ models: { [next]: { offered: true, date: "2026-12-30" } } }));
    const ask = vi.fn(async () => null);
    await probeClaudeModels({ home: dir, ask });
    const [major, minor] = next.slice("claude-opus-".length).split("-").map(Number);
    expect(ask.mock.calls.map(([model]) => model)).toContain(`claude-opus-${major}-${minor + 1}`);
    expect(ask.mock.calls.map(([model]) => model)).not.toContain(next);
    expect(next).not.toBe(CLAUDE_NEWEST.opus);
  });

  it("startClaudeProbe detaches once per day and honors the opt-out", () => {
    const dir = home();
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawnFn = vi.fn(() => child);
    const options = { home: dir, env: {}, argv: ["node", "/tmp/kj.js", "--version"], now: Date.UTC(2026, 11, 30), spawnFn };
    startClaudeProbe(options);
    startClaudeProbe({ ...options, now: options.now + 1000 });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn).toHaveBeenCalledWith(process.execPath, expect.arrayContaining(["models", "probe"]), expect.objectContaining({ detached: true, stdio: "ignore" }));
    expect(child.unref).toHaveBeenCalledTimes(1);
    startClaudeProbe({ ...options, now: options.now + 86400000, env: { KJ_NO_UPDATE_CHECK: "1" } });
    expect(spawnFn).toHaveBeenCalledTimes(1);
    startClaudeProbe({ ...options, now: options.now + 86400000 });
    expect(spawnFn).toHaveBeenCalledTimes(2);
  });
});
