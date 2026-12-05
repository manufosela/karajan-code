// HU-5441: each kj review call records its verdict (approved or rejected) in its usage entry,
// without prompts, code or reviewer prose.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { defaultCommandRunner } from "../../src/infrastructure/command-runner.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { generatePlanId } from "../../src/plan/plan-id.js";
import { readUsage } from "../../src/usage/record.js";
import { withKarajanHome } from "../../src/utils/paths.js";

const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "KJ_PLANS_DIR"];
const STDERR = "OpenAI Codex v0.146.1\n--------\nmodel: gpt-6.1-terra\nprovider: openai\n--------\n";
const REJECTED = JSON.stringify({
  approved: false, non_blocking_suggestions: [], summary: "SECRET_SUMMARY_HU5441", confidence: 0.9,
  blocking_issues: [{ id: "R-1", severity: "high", category: "correctness", file: "README.md", line: 1, description: "SECRET_FINDING_HU5441", suggested_fix: "fix" }],
});
const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "SECRET_OK_HU5441", confidence: 0.95 });
const thisMonth = () => new Date().toISOString().slice(0, 7);

let dir, home, cwd0, exit0, env0, spy;
beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-rev-verdict-")));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-rev-verdict-home-"));
  [cwd0, exit0, env0] = [process.cwd(), process.exitCode, Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))];
  process.env.CLAUDECODE = "1";
  for (const k of ENV_KEYS.slice(1)) delete process.env[k];
  process.exitCode = 0;
  const git = (...a) => execFileSync("git", ["-C", dir, ...a]);
  for (const cmd of [["init", "-q", "-b", "main"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]]) git(...cmd);
  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  for (const cmd of [["add", "README.md"], ["commit", "-qm", "base"], ["checkout", "-qb", "feat/HU-5441-test"]]) git(...cmd);
  await withKarajanHome(home, () => savePlan(dir, {
    version: 2, planId: generatePlanId(), name: "backlog", task: "t", status: "ready", createdAt: new Date().toISOString(),
    hus: [{ id: "hu_HU-5441", short_id: "HU-5441", title: "Card HU-5441", status: "running", complexity: { tier: "standard", reason: "test" } }],
  }));
  process.chdir(dir);
});
afterEach(() => {
  spy?.mockRestore();
  process.chdir(cwd0);
  process.exitCode = exit0;
  for (const [k, v] of Object.entries(env0)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const d of [dir, home]) fs.rmSync(d, { recursive: true, force: true });
});

async function runReview(stdout, stagedText) {
  fs.writeFileSync(path.join(dir, "README.md"), `${stagedText}\n`);
  execFileSync("git", ["-C", dir, "add", "README.md"]);
  spy?.mockRestore();
  spy = vi.spyOn(defaultCommandRunner, "run").mockResolvedValue({ exitCode: 0, stdout, stderr: STDERR });
  const config = { projectDir: dir, coder: "claude", reviewer: "codex", roles: { coder: { provider: "claude", model: null }, reviewer: { provider: "codex", model: null } } };
  return withKarajanHome(home, () => reviewGateCommand({ config, flags: { staged: true, sonar: false, task: "SECRET_PROMPT_HU5441" } }));
}

describe("kj review usage verdict recording (HU-5441)", () => {
  it("records approved and rejected verdicts in each review call's usage entry without prompts or code", async () => {
    expect((await runReview(REJECTED, "SECRET_CODE_V1_HU5441")).verdict).toBe("rejected");
    expect((await runReview(APPROVED, "SECRET_CODE_V2_HU5441")).verdict).toBe("approved");
    const usage = readUsage(thisMonth(), { home });
    expect(usage).toHaveLength(2);
    expect(usage[0]).toMatchObject({ provider: "codex", role: "reviewer", model: "gpt-6.1-terra", verdict: "rejected" });
    expect(usage[1]).toMatchObject({ provider: "codex", role: "reviewer", model: "gpt-6.1-terra", verdict: "approved" });
    const raw = JSON.stringify(usage);
    for (const s of ["SECRET_CODE_V1_HU5441", "SECRET_CODE_V2_HU5441", "SECRET_PROMPT_HU5441", "SECRET_FINDING_HU5441", "SECRET_SUMMARY_HU5441", "SECRET_OK_HU5441"]) expect(raw).not.toContain(s);
  });

  it("leaves verdict null when the reviewer returns no parseable verdict", async () => {
    await expect(runReview("not a json verdict", "SECRET_CODE_V3_HU5441")).rejects.toThrow();
    const [entry] = readUsage(thisMonth(), { home });
    expect(entry).toMatchObject({ provider: "codex", role: "reviewer", model: "gpt-6.1-terra" });
    expect(entry.verdict ?? null).toBeNull();
    expect(JSON.stringify(entry)).not.toContain("SECRET_CODE_V3_HU5441");
  });
});
