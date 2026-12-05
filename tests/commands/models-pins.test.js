// HU-5442: kj models flags models pinned in personal or project kj config (roles.<role>.model,
// reviewer_options.model) that their agent CLI no longer offers, naming the config file and role.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
const OFFERED_CODEX = [["gpt-6-luna"], ["gpt-6.1-terra"], ["gpt-6.2-sol"]];

let tmp, binDir, codexDir, kjHome, projectDir, personalConfig, projectConfig;
const cache = (entries) => fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: entries.map(([slug, visibility = "list"]) => ({ slug, visibility })) }));
const writeYaml = (file, content) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
const runKj = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: projectDir,
    encoding: "utf8",
    env: { ...process.env, HOME: tmp, KARAJAN_HOME: kjHome, CODEX_HOME: codexDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", KJ_NO_UPDATE_CHECK: "1" },
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};
const runModelsJson = () => {
  const res = runKj(["models", "--json"]);
  expect(res.code, res.stderr).toBe(0);
  return JSON.parse(res.stdout);
};
const retiredBlock = (stdout) => {
  const start = stdout.search(/^Retired\b/im);
  if (start < 0) return "";
  const rest = stdout.slice(start);
  const end = rest.search(/\nNotes\b/i);
  return end < 0 ? rest : rest.slice(0, end);
};
const hasRetiredLine = (stdout, tokens, absent = []) => retiredBlock(stdout).split("\n").some((line) => tokens.every((t) => line.includes(t)) && absent.every((a) => !line.includes(a)));

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-pins-")));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", "kj-home", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(d, { recursive: true });
  personalConfig = path.join(kjHome, "kj.config.yml");
  projectConfig = path.join(projectDir, ".karajan", "kj.config.yml");
  writeYaml(personalConfig, "");
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\ngemini-4-carbon-medium\\tGemini 4 Carbon\\n'\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models retired config pins (HU-5442)", () => {
  it("flags retired pins in the personal config (reviewer_options.model and roles.<role>.model) naming the file and role, and skips offered ones", () => {
    cache([...OFFERED_CODEX, ["gpt-5.4", "hide"]]);
    const personalYaml = "reviewer_options:\n  model: gpt-5.4\nroles:\n  solomon:\n    provider: agy\n    model: gemini-3-retired\n  coder:\n    provider: codex\n    model: gpt-6.2-sol\n";
    writeYaml(personalConfig, personalYaml);

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    expect(hasRetiredLine(plain.stdout, ["gpt-5.4", "reviewer", personalConfig])).toBe(true);
    expect(hasRetiredLine(plain.stdout, ["gemini-3-retired", "solomon", personalConfig])).toBe(true);
    expect(retiredBlock(plain.stdout)).not.toContain("gpt-6.2-sol");

    const data = runModelsJson();
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-5.4", role: "reviewer", file: personalConfig }));
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "agy", model: "gemini-3-retired", role: "solomon", file: personalConfig }));
    expect(data.retired.map((r) => r.model)).not.toContain("gpt-6.2-sol");
    expect(fs.readFileSync(personalConfig, "utf8")).toBe(personalYaml);
  });

  it("flags retired pins in the project config alongside personal config, naming each entry's own config file and role", () => {
    cache(OFFERED_CODEX);
    writeYaml(personalConfig, "coder: codex\nroles:\n  solomon:\n    provider: agy\n    model: gemini-3-retired\n");
    writeYaml(projectConfig, "reviewer_options:\n  model: gpt-5.4\nroles:\n  coder:\n    model: gpt-5.4-mini\n  planner:\n    provider: agy\n    model: gemini-4-carbon-medium\n");

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    expect(hasRetiredLine(plain.stdout, ["gpt-5.4", "reviewer", projectConfig], [personalConfig])).toBe(true);
    expect(hasRetiredLine(plain.stdout, ["gpt-5.4-mini", "coder", projectConfig], [personalConfig])).toBe(true);
    expect(hasRetiredLine(plain.stdout, ["gemini-3-retired", "solomon", personalConfig], [projectConfig])).toBe(true);
    expect(retiredBlock(plain.stdout)).not.toContain("gemini-4-carbon-medium");

    const data = runModelsJson();
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-5.4", role: "reviewer", file: projectConfig }));
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-5.4-mini", role: "coder", file: projectConfig }));
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "agy", model: "gemini-3-retired", role: "solomon", file: personalConfig }));
    expect(data.retired.map((r) => r.model)).not.toContain("gemini-4-carbon-medium");
  });

  it("reports nothing retired when every model pinned in personal and project config is still offered by its CLI", () => {
    cache(OFFERED_CODEX);
    writeYaml(personalConfig, "reviewer_options:\n  model: gpt-6.1-terra\nroles:\n  solomon:\n    provider: agy\n    model: gemini-4-neon-high\n");
    writeYaml(projectConfig, "roles:\n  coder:\n    provider: codex\n    model: gpt-6.2-sol\n");

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    const retired = retiredBlock(plain.stdout);
    expect(retired).toMatch(/\bnone\b/i);
    for (const token of ["gpt-6.1-terra", "gpt-6.2-sol", "gemini-4-neon-high", personalConfig, projectConfig]) expect(retired).not.toContain(token);
    expect(runModelsJson().retired).toEqual([]);
  });
});
