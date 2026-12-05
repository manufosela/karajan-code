// HU-5436: kj models weighs proposals with usage figures per agent and role, suggests a trial on
// missing records, carries the same figures in --json, and notes unreadable usage without failing.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendUsage } from "../../src/usage/record.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "cli.js");
const NO_RECORD = { calls: 0, meanTokens: null, meanDurationMs: null };
let tmp, binDir, codexDir, kjHome, projectDir;
const cache = (slugs) => fs.writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: "list" })) }));
const logCall = (entry, iso = "2026-12-02T10:00:00Z") => appendUsage(entry, { home: kjHome, now: new Date(iso) });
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
const proposalsBlock = (stdout) => stdout.slice(stdout.search(/proposals/i), stdout.search(/retired/i));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-models-usage-"));
  [binDir, codexDir, kjHome, projectDir] = ["bin", "codex", ".karajan", "project"].map((d) => path.join(tmp, d));
  for (const d of [binDir, codexDir, kjHome, projectDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(kjHome, "kj.config.yml"), "");
  fs.writeFileSync(path.join(binDir, "agy"), "#!/bin/sh\nprintf 'gemini-4-neon-high\\tGemini 4 Neon\\n'\n", { mode: 0o755 });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("kj models usage figures (HU-5436)", () => {
  it("weighs each proposal with calls, mean tokens and mean duration per agent and role across months", () => {
    cache(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-terra", "gpt-6.2-sol"]);
    logCall({ provider: "codex", role: "coder", model: "gpt-6.1-terra", tokensIn: 600, tokensOut: 100, cachedTokens: 0, durationMs: 4000 }, "2026-11-28T10:00:00Z");
    logCall({ provider: "codex", role: "coder", model: "gpt-6.1-terra", tokensIn: 700, tokensOut: 200, cachedTokens: 0, durationMs: 6000 }, "2026-12-01T10:00:00Z");
    logCall({ provider: "codex", role: "coder", model: "gpt-6.2-terra", tokensIn: 400, tokensOut: 100, cachedTokens: 0, durationMs: 3000 });
    logCall({ provider: "codex", role: "reviewer", model: "gpt-6.1-terra", tokensIn: 250, tokensOut: 50, cachedTokens: 0, durationMs: 2000 });
    logCall({ provider: "codex", role: "reviewer", model: "gpt-6.2-terra", tokensIn: 150, tokensOut: 50, cachedTokens: 0, durationMs: 1000 });
    // Calls of another provider, role or model must not enter these proposals' figures.
    logCall({ provider: "claude", role: "coder", model: "gpt-6.1-terra", tokensIn: 9999, tokensOut: 1, cachedTokens: 0, durationMs: 99000 });
    logCall({ provider: "codex", role: "solomon", model: "gpt-6.1-terra", tokensIn: 8888, tokensOut: 2, cachedTokens: 0, durationMs: 88000 });
    logCall({ provider: "codex", role: "coder", model: "gpt-6.2-sol", tokensIn: 7777, tokensOut: 3, cachedTokens: 0, durationMs: 77000 });

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    const block = proposalsBlock(plain.stdout);
    for (const p of [/coder/i, /reviewer/i, /\b2\s+calls?\b|\bcalls?[:=\s]+2\b/i, /\b800\b/, /\b500\b/, /\b300\b/, /\b200\b/, /\b5(?:\.0)?\s*s\b|\b5000\s*ms\b/i, /\b3(?:\.0)?\s*s\b|\b3000\s*ms\b/i, /\b2(?:\.0)?\s*s\b|\b2000\s*ms\b/i, /\b1(?:\.0)?\s*s\b|\b1000\s*ms\b/i]) expect(block).toMatch(p);
    expect(block).not.toMatch(/9999|8888|7777|\btrial\b/i);

    const data = runModelsJson();
    expect(data.notes).toEqual([]);
    const byRole = Object.fromEntries(data.proposals.filter((p) => p.agent === "codex").map((p) => [p.role, p]));
    expect(byRole.coder).toMatchObject({ agent: "codex", role: "coder", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra", usage: { current: { calls: 2, meanTokens: 800, meanDurationMs: 5000 }, proposed: { calls: 1, meanTokens: 500, meanDurationMs: 3000 } }, trial: null });
    expect(byRole.reviewer).toMatchObject({ agent: "codex", role: "reviewer", current: "gpt-6.1-terra", proposed: "gpt-6.2-terra", usage: { current: { calls: 1, meanTokens: 300, meanDurationMs: 2000 }, proposed: { calls: 1, meanTokens: 200, meanDurationMs: 1000 } }, trial: null });
  });

  it("says a model has no record and suggests a trial on standard cards before the deep tier", () => {
    cache(["gpt-6-luna", "gpt-6.1-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    logCall({ provider: "codex", role: "coder", model: "gpt-6-luna", tokensIn: 300, tokensOut: 100, cachedTokens: 0, durationMs: 2000 });

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    const block = proposalsBlock(plain.stdout);
    for (const p of [/\b400\b/, /no\s+(?:usage\s+)?record|none/i, /trial/i, /standard/i, /deep/i]) expect(block).toMatch(p);

    const data = runModelsJson();
    expect(data.notes).toEqual([]);
    const [proposal] = data.proposals.filter((p) => p.agent === "codex");
    expect(proposal).toMatchObject({ agent: "codex", role: "coder", current: "gpt-6-luna", proposed: "gpt-6.1-luna", usage: { current: { calls: 1, meanTokens: 400, meanDurationMs: 2000 }, proposed: NO_RECORD } });
    for (const word of [/trial/i, /standard/i, /deep/i]) expect(proposal.trial).toMatch(word);

    fs.rmSync(path.join(kjHome, "usage"), { recursive: true, force: true });
    const empty = runModelsJson();
    expect(empty.notes).toEqual([]);
    expect(empty.proposals.find((p) => p.agent === "codex")).toMatchObject({ usage: { current: NO_RECORD, proposed: NO_RECORD }, trial: expect.stringMatching(/standard/i) });
  });

  it("never fails when the usage record is unreadable and leaves a note", () => {
    cache(["gpt-6-luna", "gpt-6.1-luna", "gpt-6.1-terra", "gpt-6.2-sol"]);
    fs.mkdirSync(path.join(kjHome, "usage"), { recursive: true });
    fs.writeFileSync(path.join(kjHome, "usage", "2026-12.jsonl"), "{not-json\n");

    const plain = runKj(["models"]);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stdout).toContain("gpt-6.1-luna");
    for (const p of [/notes/i, /usage|2026-12\.jsonl/i]) expect(plain.stdout).toMatch(p);

    const data = runModelsJson();
    expect(data.proposals).toContainEqual(expect.objectContaining({ agent: "codex", current: "gpt-6-luna", proposed: "gpt-6.1-luna" }));
    expect(data.notes).toContainEqual(expect.stringMatching(/usage|2026-12\.jsonl/i));

    fs.rmSync(path.join(kjHome, "usage"), { recursive: true, force: true });
    fs.writeFileSync(path.join(kjHome, "usage"), "not a directory");
    const unreadableDir = runModelsJson();
    expect(unreadableDir.proposals).toContainEqual(expect.objectContaining({ agent: "codex", current: "gpt-6-luna", proposed: "gpt-6.1-luna" }));
    expect(unreadableDir.notes).toContainEqual(expect.stringMatching(/usage/i));
  });
});
