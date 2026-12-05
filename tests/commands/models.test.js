// HU-5415: kj models lists per-agent offered models (codex cache, agy models, claude aliases),
// proposes newer models of families kj uses without applying them, and flags retired table models.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "src", "cli.js");
const MODEL_TABLE_FILE = path.join(ROOT, "src", "utils", "model-selector.js");
const CLAUDE_CATALOG = JSON.stringify({
  version: 2,
  catalog: { surface: "cc", config: { id: "cc", models: ["haiku", "sonnet", "opus"].map((f) => ({ id: `claude-${f}-5-5`, section: "main" })) } },
});

let tmp, binDir, codexDir, claudeDir, kjHome, projectDir;
const cache = (entries) => fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: entries.map(([slug, visibility = "list"]) => ({ slug, visibility })) }));
const runKj = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: projectDir,
    encoding: "utf8",
    env: { ...process.env, HOME: tmp, KARAJAN_HOME: kjHome, CODEX_HOME: codexDir, CLAUDE_CONFIG_DIR: claudeDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", KJ_NO_UPDATE_CHECK: "1" },
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};
const runModelsJson = () => {
  const res = runKj(["models", "--json"]);
  expect(res.code, res.stderr).toBe(0);
  return JSON.parse(res.stdout);
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-"));
  [binDir, codexDir, claudeDir, kjHome, projectDir] = ["bin", "codex", "claude", "kj-home", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir, path.join(claudeDir, "cache", "model-catalog"), path.join(tmp, ".claude", "cache", "model-catalog")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(kjHome, "kj.config.yml"), "");
  for (const dir of [claudeDir, path.join(tmp, ".claude")]) fs.writeFileSync(path.join(dir, "cache", "model-catalog", "test-cc.json"), CLAUDE_CATALOG);
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nif [ \"$1\" = \"models\" ]; then\n  printf 'Fetching available models...\\n' >&2\n  printf 'gemini-4-neon-high\\tGemini 4 Neon (High)\\ngemini-4-carbon-medium\\tGemini 4 Carbon (Medium)\\n'\n  exit 0\nfi\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\nprintf \"  --model <model>  Use an alias ('haiku', 'sonnet', or 'opus')\\n\"\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models (HU-5415)", () => {
  it("lists per agent the models each CLI offers today (codex cache, agy models, claude aliases)", () => {
    cache([["gpt-6-luna"], ["gpt-6.1-terra"], ["gpt-6.2-sol"], ["gpt-5.6-sol", "hide"]]);
    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    for (const token of ["codex", "agy", "claude", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gemini-4-neon-high", "gemini-4-carbon-medium", "haiku", "sonnet", "opus"]) {
      expect(plain.stdout.toLowerCase()).toContain(token.toLowerCase());
    }
    expect(plain.stdout).not.toContain("gpt-5.6-sol");

    const data = runModelsJson();
    expect(data.agents.codex.toSorted()).toEqual(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    expect(data.agents.agy.toSorted()).toEqual(["gemini-4-carbon-medium", "gemini-4-neon-high"]);
    expect(data.agents.claude).toEqual(expect.arrayContaining(["haiku", "sonnet", "opus"]));
    expect(data.proposals.filter((p) => p.agent === "codex")).toEqual([]);
    expect(data.retired).toEqual([]);
  });

  it("proposes a newer model of a family kj uses, ignores older or unused families, and never applies it", () => {
    const tableBefore = fs.readFileSync(MODEL_TABLE_FILE, "utf8");
    cache([["gpt-6-luna"], ["gpt-6.1-terra"], ["gpt-6.2-terra"], ["gpt-6.2-sol"], ["gpt-6.1-sol"], ["gpt-6.2-astra"], ["gpt-6.3-sol", "hide"]]);
    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stdout).toMatch(/propos/i);
    expect(plain.stdout).toContain("gpt-6.1-terra");
    expect(plain.stdout).toContain("gpt-6.2-terra");

    const data = runModelsJson();
    expect(data.proposals).toContainEqual(expect.objectContaining({ agent: "codex", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }));
    expect([...new Set(data.proposals.filter((p) => p.agent === "codex").map((p) => p.proposed))]).toEqual(["gpt-6.2-terra"]);
    expect(data.retired).toEqual([]);
    expect(fs.readFileSync(MODEL_TABLE_FILE, "utf8")).toBe(tableBefore);
    expect(fs.readFileSync(path.join(kjHome, "kj.config.yml"), "utf8")).toBe("");
    expect(fs.existsSync(path.join(projectDir, ".karajan", "kj.config.yml"))).toBe(false);
    expect(runModelsJson().proposals).toContainEqual(expect.objectContaining({ agent: "codex", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }));
  });

  it("reports a model of kj's tables as retired when the CLI drops or hides it", () => {
    cache([["gpt-6.1-terra", "hide"], ["gpt-6.2-sol"]]);
    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stdout).toMatch(/retired/i);
    expect(plain.stdout).toContain("gpt-6-luna");
    expect(plain.stdout).toContain("gpt-6.1-terra");

    const data = runModelsJson();
    expect(data.agents.codex).toEqual(["gpt-6.2-sol"]);
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-6-luna" }));
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-6.1-terra" }));
    expect(data.retired.map((r) => r.model)).not.toContain("gpt-6.2-sol");
  });
});
