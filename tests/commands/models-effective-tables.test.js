// HU-5451: kj models compares against the effective tables: kj defaults plus
// model_routing.by_provider for the coder and reviewer_model_by_tier for the reviewer.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
let tmp, binDir, codexDir, kjHome, projectDir, personalConfig, projectConfig;
const cache = (slugs) => fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: "list" })) }));
const writeCfg = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof obj === "string" ? obj : JSON.stringify(obj)); };
const runKj = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: projectDir, encoding: "utf8", env: { ...process.env, HOME: tmp, KARAJAN_HOME: kjHome, CODEX_HOME: codexDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", KJ_NO_UPDATE_CHECK: "1" } });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout ?? "";
};
const runJson = () => JSON.parse(runKj(["models", "--json"]));
const section = (stdout, startRe, endRe) => { const s = stdout.search(startRe); if (s < 0) return ""; const rest = stdout.slice(s); const e = rest.search(endRe); return e < 0 ? rest : rest.slice(0, e); };

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-eff-")));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", "kj-home", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(d, { recursive: true });
  [personalConfig, projectConfig] = [path.join(kjHome, "kj.config.yml"), path.join(projectDir, ".karajan", "kj.config.yml")];
  writeCfg(personalConfig, "");
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\n'\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models effective tables (HU-5451)", () => {
  it("applies reviewer_model_by_tier to the reviewer table and model_routing.by_provider to the coder table independently", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    writeCfg(personalConfig, { reviewer_model_by_tier: { codex: { trivial: "gpt-6.2-terra", standard: "gpt-6.2-terra" } } });
    const rev = runJson();
    expect(rev.proposals.filter((p) => p.agent === "codex" && p.role === "reviewer")).toEqual([]);
    expect(rev.proposals).toContainEqual(expect.objectContaining({ agent: "codex", role: "coder", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }));
    const revPlain = section(runKj(["models"]), /^Proposals\b/im, /\nRetired\b/i);
    expect(revPlain).toContain("codex coder");
    expect(revPlain).not.toContain("codex reviewer");

    writeCfg(personalConfig, { model_routing: { by_provider: { codex: { medium: "gpt-6.2-terra" } } } });
    const coder = runJson();
    expect(coder.proposals.filter((p) => p.agent === "codex" && p.role === "coder")).toEqual([]);
    expect(coder.proposals).toContainEqual(expect.objectContaining({ agent: "codex", role: "reviewer", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra" }));
  });

  it("proposes newer models for families configured in personal and project config per role without editing config", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.1-astra", "gpt-6.2-astra", "gpt-6.1-nova", "gpt-6.2-nova"]);
    const [personalYaml, projectYaml] = ["model_routing:\n  by_provider:\n    codex:\n      complex: gpt-6.1-astra\n", "reviewer_model_by_tier:\n  codex:\n    deep: gpt-6.1-nova\n"];
    writeCfg(personalConfig, personalYaml);
    writeCfg(projectConfig, projectYaml);
    const data = runJson();
    expect(data.proposals).toContainEqual(expect.objectContaining({ agent: "codex", role: "coder", current: "gpt-6.1-astra", proposed: "gpt-6.2-astra" }));
    expect(data.proposals).toContainEqual(expect.objectContaining({ agent: "codex", role: "reviewer", current: "gpt-6.1-nova", proposed: "gpt-6.2-nova" }));
    expect(data.proposals.filter((p) => p.agent === "codex")).toHaveLength(2);
    expect([fs.readFileSync(personalConfig, "utf8"), fs.readFileSync(projectConfig, "utf8")]).toEqual([personalYaml, projectYaml]);
  });

  it("judges retired models against the effective tables (clears replaced defaults and flags unoffered overrides)", () => {
    cache(["gpt-6-luna", "gpt-6.2-terra", "gpt-6.2-sol"]);
    writeCfg(personalConfig, { model_routing: { by_provider: { codex: { medium: "gpt-6.2-terra" } } } });
    expect(runJson().retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-6.1-terra" }));
    writeCfg(projectConfig, { reviewer_model_by_tier: { codex: { trivial: "gpt-6.2-terra", standard: "gpt-6.2-terra" } } });
    expect(runJson().retired).toEqual([]);
    expect(section(runKj(["models"]), /^Retired\b/im, /\nNotes\b/i)).toMatch(/\bnone\b/i);

    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    writeCfg(personalConfig, { model_routing: { by_provider: { codex: { complex: "gpt-5.4-retired" } } } });
    writeCfg(projectConfig, { reviewer_model_by_tier: { agy: { deep: "gemini-3-retired" } } });
    const data = runJson();
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "codex", model: "gpt-5.4-retired" }));
    expect(data.retired).toContainEqual(expect.objectContaining({ agent: "agy", model: "gemini-3-retired" }));
    expect(data.retired.map((r) => r.model)).not.toContain("gpt-6.2-sol");
    const retiredPlain = section(runKj(["models"]), /^Retired\b/im, /\nNotes\b/i);
    expect([retiredPlain.includes("gpt-5.4-retired"), retiredPlain.includes("gemini-3-retired")]).toEqual([true, true]);
  });
});
