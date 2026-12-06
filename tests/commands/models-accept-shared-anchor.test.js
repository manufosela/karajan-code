// HU-5460: kj models accept refuses when YAML anchors share a tier map between roles,
// leaving the personal config byte-for-byte unchanged, and still accepts unshared maps.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
const CACHE_SLUGS = ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"];
let tmp, binDir, codexDir, kjHome, projectDir, personalConfig;

const writeText = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const runKj = (args) => {
  const env = { ...process.env, HOME: tmp, KARAJAN_HOME: kjHome, CODEX_HOME: codexDir, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`, NO_COLOR: "1", KJ_NO_UPDATE_CHECK: "1" };
  for (const key of ["CODEX_CLI", "CODEX", "KJ_PLANS_DIR"]) delete env[key];
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: projectDir, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-anchor-")));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", "kj-home", "project"].map((d) => path.join(tmp, d));
  for (const dir of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(dir, { recursive: true });
  personalConfig = path.join(kjHome, "kj.config.yml");
  writeText(personalConfig, "");
  writeText(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: CACHE_SLUGS.map((slug) => ({ slug, visibility: "list" })) }));
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\n'\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models accept with YAML anchors (HU-5460)", () => {
  it("refuses when the requested role's provider map is anchored and aliased by another role, leaving personal config byte-for-byte unchanged", () => {
    const original = "# MARKER_SHARED_CODER_HU5460\nmodel_routing:\n  by_provider:\n    codex: &tiers\n      trivial: gpt-6.1-terra\n      standard: gpt-6.1-terra\n      medium: gpt-6.1-terra\nreviewer_model_by_tier:\n  codex: *tiers\n";
    writeText(personalConfig, original);
    const res = runKj(["models", "accept", "codex", "coder", "gpt-6.2-terra"]);
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/shar(?:ed|es|ing)/i);
    expect(res.stderr).toMatch(/yaml\s+anchor/i);
    expect(res.stderr).toMatch(/split/i);
    expect(res.stderr).toMatch(/by hand/i);
    expect(fs.readFileSync(personalConfig)).toEqual(Buffer.from(original, "utf8"));
  });

  it("refuses when the requested role's provider map is a YAML alias, leaving personal config byte-for-byte unchanged", () => {
    const original = "# MARKER_SHARED_ALIAS_HU5460\nmodel_routing:\n  by_provider:\n    codex: &tiers\n      trivial: gpt-6.1-terra\n      standard: gpt-6.1-terra\n      medium: gpt-6.1-terra\nreviewer_model_by_tier:\n  codex: *tiers\n";
    writeText(personalConfig, original);
    const res = runKj(["models", "accept", "codex", "reviewer", "gpt-6.2-terra"]);
    expect(res.code).not.toBe(0);
    expect(res.stderr).toMatch(/shar(?:ed|es|ing)/i);
    expect(res.stderr).toMatch(/yaml\s+anchor/i);
    expect(res.stderr).toMatch(/split/i);
    expect(res.stderr).toMatch(/by hand/i);
    expect(fs.readFileSync(personalConfig)).toEqual(Buffer.from(original, "utf8"));
  });

  it("refuses symmetrically when reviewer_model_by_tier holds the anchor and model_routing.by_provider aliases it", () => {
    const original = "# MARKER_SHARED_REV_ANCHOR_HU5460\nreviewer_model_by_tier:\n  codex: &rev_tiers\n    trivial: gpt-6.1-terra\n    standard: gpt-6.1-terra\n    medium: gpt-6.1-terra\nmodel_routing:\n  by_provider:\n    codex: *rev_tiers\n";
    writeText(personalConfig, original);
    const revRes = runKj(["models", "accept", "codex", "reviewer", "gpt-6.2-terra"]);
    expect(revRes.code).not.toBe(0);
    expect(revRes.stderr).toMatch(/shar(?:ed|es|ing)/i);
    expect(revRes.stderr).toMatch(/yaml\s+anchor/i);
    expect(revRes.stderr).toMatch(/split/i);
    expect(revRes.stderr).toMatch(/by hand/i);
    expect(fs.readFileSync(personalConfig)).toEqual(Buffer.from(original, "utf8"));
    const coderRes = runKj(["models", "accept", "codex", "coder", "gpt-6.2-terra"]);
    expect(coderRes.code).not.toBe(0);
    expect(coderRes.stderr).toMatch(/shar(?:ed|es|ing)/i);
    expect(coderRes.stderr).toMatch(/yaml\s+anchor/i);
    expect(coderRes.stderr).toMatch(/split/i);
    expect(coderRes.stderr).toMatch(/by hand/i);
    expect(fs.readFileSync(personalConfig)).toEqual(Buffer.from(original, "utf8"));
  });

  it("still accepts and updates only the requested role when the personal config has no YAML anchor", () => {
    const original = "# MARKER_NO_ANCHOR_HU5460\nmodel_routing:\n  by_provider:\n    codex:\n      medium: gpt-6.1-terra\nreviewer_model_by_tier:\n  codex:\n    trivial: gpt-6.1-terra\n    standard: gpt-6.1-terra\n";
    writeText(personalConfig, original);
    const res = runKj(["models", "accept", "codex", "coder", "gpt-6.2-terra"]);
    expect(res.code, res.stderr).toBe(0);
    const updated = fs.readFileSync(personalConfig, "utf8");
    expect(updated).toContain("# MARKER_NO_ANCHOR_HU5460");
    expect(yaml.load(updated)).toEqual({ model_routing: { by_provider: { codex: { medium: "gpt-6.2-terra" } } }, reviewer_model_by_tier: { codex: { trivial: "gpt-6.1-terra", standard: "gpt-6.1-terra" } } });
  });

  it("still accepts and updates only the requested role when the role's anchor is not aliased anywhere", () => {
    const original = "# MARKER_UNALIASED_ANCHOR_HU5460\nmodel_routing:\n  by_provider:\n    claude: &claude_tiers\n      trivial: haiku\n    codex: &solo_tiers\n      medium: gpt-6.1-terra\nreviewer_model_by_tier:\n  claude: *claude_tiers\n  codex: &solo_rev\n    trivial: gpt-6.1-terra\n    standard: gpt-6.1-terra\n";
    writeText(personalConfig, original);
    const coderRes = runKj(["models", "accept", "codex", "coder", "gpt-6.2-terra"]);
    expect(coderRes.code, coderRes.stderr).toBe(0);
    const afterCoder = fs.readFileSync(personalConfig, "utf8");
    expect(afterCoder).toContain("# MARKER_UNALIASED_ANCHOR_HU5460");
    expect(yaml.load(afterCoder)).toEqual({ model_routing: { by_provider: { claude: { trivial: "haiku" }, codex: { medium: "gpt-6.2-terra" } } }, reviewer_model_by_tier: { claude: { trivial: "haiku" }, codex: { trivial: "gpt-6.1-terra", standard: "gpt-6.1-terra" } } });
    const revRes = runKj(["models", "accept", "codex", "reviewer", "gpt-6.2-terra"]);
    expect(revRes.code, revRes.stderr).toBe(0);
    expect(yaml.load(fs.readFileSync(personalConfig, "utf8"))).toEqual({ model_routing: { by_provider: { claude: { trivial: "haiku" }, codex: { medium: "gpt-6.2-terra" } } }, reviewer_model_by_tier: { claude: { trivial: "haiku" }, codex: { trivial: "gpt-6.2-terra", standard: "gpt-6.2-terra" } } });
  });
});
