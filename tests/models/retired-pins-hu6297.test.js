import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as child from "node:child_process";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { addAccount } from "../../src/accounts/store.js";
import { retiredModelPins, retiredPinLine, uncheckedPinsLine } from "../../src/models/retired-pins.js";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, ...Object.fromEntries(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].map((name) => [name, vi.fn(() => { throw new Error("unexpected process"); })])) };
});

let root, home, project, codex, globalFile, projectFile, localFile;
const model = "gpt-5.6-terra", replacement = "gpt-6.1-terra";
const role = (agent = "codex", pin = model) => ({ roles: { reviewer: { provider: agent, model: pin } } });
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const migrations = (dir, body = `"${model}" = "${replacement}"`) => fs.writeFileSync(path.join(dir, "config.toml"), `[notice.model_migrations]\n${body}\n`);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "hu6297-"));
  home = path.join(root, "home"); project = path.join(root, "project"); codex = path.join(root, "codex");
  for (const dir of [home, path.join(project, ".karajan"), codex]) fs.mkdirSync(dir, { recursive: true });
  globalFile = path.join(home, "kj.config.yml"); projectFile = path.join(project, ".karajan", "kj.config.yml"); localFile = path.join(project, ".karajan", "kj.config.local.yml");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", home); vi.stubEnv("CODEX_HOME", codex); vi.stubEnv("HOME", root);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("retired pinned models", () => {
  it("explains when pins cannot be checked without exposing later error lines", () => {
    const line = uncheckedPinsLine(new Error("MARKER_config_file cannot be read\nMARKER_extra_detail"));
    expect(line).toMatch(/could not check (?:the )?pinned models/i);
    expect(line).toContain("MARKER_config_file");
    expect(line).not.toContain("MARKER_extra_detail");
  });
  it("finds the provider from a prefixed coder pin", async () => {
    write(globalFile, { roles: { coder: { model: `codex/${model}` } } }); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, key: "roles.coder.model", agent: "codex", model, replacement }] });
  });
  it("formats replacements and unknown replacements with their reasons", () => {
    const pin = { file: "MARKER_file", key: "roles.coder.model", model, agent: "codex" };
    const line = retiredPinLine({ ...pin, replacement });
    for (const value of [pin.file, pin.key, model, replacement]) expect(line).toContain(value);
    const unknown = retiredPinLine({ ...pin, reason: "MARKER_reason" });
    for (const value of [pin.file, pin.key, model, "no replacement is known", "MARKER_reason"]) expect(unknown).toContain(value);
    expect(retiredPinLine({ ...pin, reason: "retired" }).match(/retired/gi)).toHaveLength(1);
  });
  it.each(["global", "project", "local"])("finds a role pin in the %s file", async (where) => {
    const file = { global: globalFile, project: projectFile, local: localFile }[where];
    write(file, role()); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file, key: "roles.reviewer.model", agent: "codex", model, replacement }], notes: [] });
  });
  it.each([
    ["coder_options.model", { coder: "codex", coder_options: { model } }],
    ["reviewer_options.model", { reviewer: "codex", reviewer_options: { model } }],
    ["model_routing.fixed.coder", { coder: "codex", model_routing: { fixed: { coder: model } } }],
    ["model_routing.fixed.reviewer", { reviewer: "codex", model_routing: { fixed: { reviewer: model } } }],
    ["model_routing.by_provider.codex.high", { model_routing: { by_provider: { codex: { high: model } } } }],
    ["reviewer_model_by_tier.codex.standard", { reviewer_model_by_tier: { codex: { standard: model } } }],
  ])("finds %s", async (key, config) => {
    write(globalFile, config); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, key, agent: "codex", model, replacement }], notes: [] });
  });
  it("checks a fixed reviewer against the HU router's paired codex agent", async () => {
    write(globalFile, { coder: "claude", reviewer: "agy", model_routing: { fixed: { reviewer: model } } }); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, key: "model_routing.fixed.reviewer", agent: "codex", model, replacement }] });
  });
  it("attributes a global fixed coder pin to its own file's coder", async () => {
    write(globalFile, { coder: "claude", model_routing: { fixed: { coder: model } } });
    write(projectFile, { coder: "codex" }); recordDeadModel({ provider: "claude", model });
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, key: "model_routing.fixed.coder", agent: "claude", model }] });
  });
  it("does not assign an overridden global fixed coder pin to the project coder", async () => {
    write(globalFile, { coder: "opencode", model_routing: { fixed: { coder: model } } });
    write(projectFile, { coder: "codex", model_routing: { fixed: { coder: "MARKER_current_model" } } }); migrations(codex);
    expect(await retiredModelPins(project)).toEqual({ pins: [], notes: [] });
  });
  it.each([
    ["fallback", { provider: "codex", model }, "roles.reviewer.fallback.model"],
    ["nested fallback", { provider: "opencode", fallback: { provider: "codex", model } }, "roles.reviewer.fallback.fallback.model"],
  ])("checks the %s on its own provider", async (_label, fallback, key) => {
    write(projectFile, { roles: { reviewer: { fallback } } }); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: projectFile, key, agent: "codex", model, replacement }] });
  });
  it.each([
    ["fallback", { provider: "codex" }, { model }, "roles.reviewer.fallback.model"],
    ["nested fallback", { provider: "opencode", fallback: { provider: "codex" } }, { fallback: { model } }, "roles.reviewer.fallback.fallback.model"],
  ])("inherits the global provider for a project %s model", async (_label, globalFallback, projectFallback, key) => {
    write(globalFile, { roles: { reviewer: { fallback: globalFallback } } });
    write(projectFile, { roles: { reviewer: { fallback: projectFallback } } }); migrations(codex);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: projectFile, key, agent: "codex", model, replacement }] });
  });
  it.each([
    ["fallback on opencode", { provider: "opencode", model }],
    ["nested fallback on opencode", { provider: "codex", fallback: { provider: "opencode", model } }],
    ["fallback without a provider", { model }],
    ["nested fallback without a provider", { provider: "codex", fallback: { model } }],
  ])("does not apply codex migrations to %s", async (_label, fallback) => {
    write(projectFile, { roles: { reviewer: { fallback } } }); migrations(codex);
    expect(await retiredModelPins(project)).toEqual({ pins: [], notes: [] });
  });
  it("reports a fixed pin only once when two agents retired it", async () => {
    write(globalFile, { coder: "claude", reviewer: "agy", model_routing: { fixed: { reviewer: model } } });
    recordDeadModel({ provider: "agy", model }); recordDeadModel({ provider: "codex", model });
    const result = await retiredModelPins(project);
    expect(result.pins).toHaveLength(1);
    expect(result.pins[0]).toMatchObject({ file: globalFile, key: "model_routing.fixed.reviewer", model });
  });
  it("reports remembered dead models with no known replacement", async () => {
    write(globalFile, role()); recordDeadModel({ provider: "codex", model, reason: "retired" });
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, key: "roles.reviewer.model", agent: "codex", model, replacement: null, reason: "retired" }], notes: [] });
  });
  it("follows a migration chain to its final replacement", async () => {
    write(globalFile, role()); migrations(codex, `"${model}" = "gpt-6.1-terra"\n"gpt-6.1-terra" = "gpt-6.2-sol"`);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ model, replacement: "gpt-6.2-sol" }], notes: [] });
  });
  it("terminates a migration cycle without inventing a replacement", async () => {
    write(globalFile, role()); migrations(codex, `"${model}" = "gpt-6.1-terra"\n"gpt-6.1-terra" = "${model}"`);
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ model, replacement: null }] });
  });
  it("reads migrations from an added codex account", async () => {
    const account = path.join(root, "account"); fs.mkdirSync(account); migrations(account); addAccount({ id: "work", provider: "codex", dir: account }); write(globalFile, role());
    expect(await retiredModelPins(project)).toMatchObject({ pins: [{ file: globalFile, model, replacement }], notes: [] });
  });
  it("does not apply codex migrations to another agent", async () => {
    write(globalFile, role("opencode")); migrations(codex);
    expect(await retiredModelPins(project)).toEqual({ pins: [], notes: [] });
  });
  it("notes invalid TOML and still reports remembered dead pins", async () => {
    write(globalFile, role()); recordDeadModel({ provider: "codex", model }); fs.writeFileSync(path.join(codex, "config.toml"), "[invalid\n");
    const result = await retiredModelPins(project);
    expect(result.pins).toMatchObject([{ file: globalFile, model, replacement: null }]);
    expect(JSON.stringify(result.notes)).toContain(path.join(codex, "config.toml"));
  });
  it("has no notes for a missing TOML or current pins", async () => {
    expect(await retiredModelPins(project)).toEqual({ pins: [], notes: [] });
    write(globalFile, role("codex", "gpt-6.2-sol")); migrations(codex);
    expect(await retiredModelPins(project)).toEqual({ pins: [], notes: [] });
  });
  it("never changes config bytes or starts a process", async () => {
    write(globalFile, role()); write(projectFile, {}); write(localFile, {}); migrations(codex);
    const files = [globalFile, projectFile, localFile, path.join(codex, "config.toml")];
    const before = files.map((f) => fs.readFileSync(f, "utf8"));
    const calls = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"].map((name) => child[name]);
    calls.forEach((call) => call.mockClear());
    const result = await retiredModelPins(project);
    expect(result.pins).toHaveLength(1);
    expect(files.map((f) => fs.readFileSync(f, "utf8"))).toEqual(before);
    expect(calls.every((call) => call.mock.calls.length === 0)).toBe(true);
  });
});
