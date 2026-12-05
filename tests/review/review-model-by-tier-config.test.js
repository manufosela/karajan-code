// HU-5451: reviewer_model_by_tier.<provider>.<tier> in kj config wins over kj's default table for
// that tier, while keeping defaults for other tiers and staying below an explicit pin.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadConfig } from "../../src/config.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { defaultCommandRunner } from "../../src/infrastructure/command-runner.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { generatePlanId } from "../../src/plan/plan-id.js";
import { readUsage } from "../../src/usage/record.js";
import { withKarajanHome } from "../../src/utils/paths.js";

const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "ok", confidence: 0.95 });
const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "KJ_PLANS_DIR"];
const modelArg = (args) => (args.includes("--model") ? args[args.indexOf("--model") + 1] ?? null : null);
const writeCfg = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj)); };

let dir, home, cwd0, exit0, env0, spy;
beforeEach(() => {
  [dir, home] = ["kj-rev-tier-cfg-", "kj-rev-tier-cfg-home-"].map((p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))));
  [cwd0, exit0, env0] = [process.cwd(), process.exitCode, Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))];
  process.env.CLAUDECODE = "1";
  for (const k of ENV_KEYS.slice(1)) delete process.env[k];
  process.exitCode = 0;
  const git = (...a) => execFileSync("git", ["-C", dir, ...a]);
  for (const cmd of [["init", "-q", "-b", "main"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]]) git(...cmd);
  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  for (const cmd of [["add", "README.md"], ["commit", "-qm", "base"]]) git(...cmd);
  process.chdir(dir);
  spy = vi.spyOn(defaultCommandRunner, "run").mockImplementation(async (cmd, args = []) => {
    const m = modelArg(args);
    if (String(cmd).includes("agy")) return { exitCode: 0, stdout: JSON.stringify({ status: "SUCCESS", response: APPROVED }), stderr: "" };
    return { exitCode: 0, stdout: APPROVED, stderr: m ? `OpenAI Codex v0.146.1\n--------\nmodel: ${m}\nprovider: openai\n--------\n` : "" };
  });
});
afterEach(() => {
  spy?.mockRestore();
  process.chdir(cwd0);
  process.exitCode = exit0;
  for (const [k, v] of Object.entries(env0)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
});

const reviewCard = ({ id, tier, personal, project = null }) => withKarajanHome(home, async () => {
  writeCfg(path.join(home, "kj.config.yml"), personal);
  if (project) writeCfg(path.join(dir, ".karajan", "kj.config.yml"), project);
  execFileSync("git", ["-C", dir, "checkout", "-qB", `feat/${id}-${tier}`]);
  await savePlan(dir, { version: 2, planId: generatePlanId(), name: "b", task: "t", status: "ready", createdAt: new Date().toISOString(), hus: [{ id: `hu_${id}`, short_id: id, title: id, status: "running", complexity: { tier, reason: "test" } }] });
  fs.writeFileSync(path.join(dir, "README.md"), `change for ${id} ${tier}\n`);
  execFileSync("git", ["-C", dir, "add", "README.md"]);
  const { config } = await loadConfig(dir);
  spy.mockClear();
  const record = await reviewGateCommand({ config: { ...config, projectDir: dir }, flags: { staged: true, sonar: false } });
  return { record, args: spy.mock.calls[0]?.[1] ?? [], usage: readUsage(new Date().toISOString().slice(0, 7), { home }) };
});

describe("kj review reviewer_model_by_tier config (HU-5451)", () => {
  it.each([["trivial", "gpt-6.2-luna"], ["standard", "gpt-6.2-terra"], ["deep", "gpt-6.2-sol"]])("uses config reviewer_model_by_tier over defaults for %s (%s)", async (tier, expected) => {
    const { record, args, usage } = await reviewCard({ id: "HU-951", tier, personal: { coder: "claude", reviewer: "codex", reviewer_model_by_tier: { codex: { standard: "gpt-6.2-terra" } } }, project: { reviewer_model_by_tier: { codex: { trivial: "gpt-6.2-luna" } } } });
    expect([record.verdict, record.reviewer, modelArg(args)]).toEqual(["approved", "codex", expected]);
    expect(usage).toContainEqual(expect.objectContaining({ provider: "codex", role: "reviewer", model: expected }));
  });

  it("honours reviewer_model_by_tier for another reviewer provider and leaves unmapped tiers on CLI default", async () => {
    const personal = { coder: "claude", reviewer: "agy", reviewer_model_by_tier: { agy: { deep: "gemini-4-neon-high" } } };
    const [deep, standard] = [await reviewCard({ id: "HU-952", tier: "deep", personal }), await reviewCard({ id: "HU-953", tier: "standard", personal })];
    expect([deep.record.verdict, modelArg(deep.args), standard.record.verdict, modelArg(standard.args)]).toEqual(["approved", "gemini-4-neon-high", "approved", null]);
  });

  it.each([["roles.reviewer.model", { roles: { reviewer: { provider: "codex", model: "gpt-6.2-astra" } } }], ["reviewer_options.model", { reviewer_options: { model: "gpt-6.2-astra" } }]])("keeps an explicit %s pin above reviewer_model_by_tier", async (_label, pin) => {
    const { record, args, usage } = await reviewCard({ id: "HU-954", tier: "standard", personal: { coder: "claude", reviewer: "codex", reviewer_model_by_tier: { codex: { standard: "gpt-6.2-terra" } }, ...pin } });
    expect([record.verdict, modelArg(args)]).toEqual(["approved", "gpt-6.2-astra"]);
    expect(usage).toContainEqual(expect.objectContaining({ provider: "codex", role: "reviewer", model: "gpt-6.2-astra" }));
  });
});
