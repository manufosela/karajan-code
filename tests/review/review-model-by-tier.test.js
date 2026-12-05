// HU-5414: kj review picks the reviewer model from the card tier (trivial/standard →
// gpt-6.1-terra, deep → gpt-6.2-sol for codex), records it in usage, and lets a hand-set
// roles.reviewer.model win over the tier.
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

const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "ok", confidence: 0.95 });
const ENV_KEYS = ["CLAUDECODE", "CLAUDE_CODE", "CODEX_CLI", "CODEX", "KJ_PLANS_DIR"];
const thisMonth = () => new Date().toISOString().slice(0, 7);
const modelArg = (args) => (args.includes("--model") ? args[args.indexOf("--model") + 1] ?? null : null);

let dir, home, cwd0, exit0, env0, runnerSpy;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-tier-")));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-tier-home-"));
  cwd0 = process.cwd();
  exit0 = process.exitCode;
  env0 = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.CLAUDECODE = "1";
  for (const k of ["CLAUDE_CODE", "CODEX_CLI", "CODEX", "KJ_PLANS_DIR"]) delete process.env[k];
  process.exitCode = 0;
  const git = (...args) => execFileSync("git", ["-C", dir, ...args]);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  git("add", "README.md");
  git("commit", "-qm", "base");
  process.chdir(dir);
  runnerSpy = vi.spyOn(defaultCommandRunner, "run").mockImplementation(async (_cmd, args = []) => {
    const model = modelArg(args);
    const stderr = model ? `OpenAI Codex v0.146.1\n--------\nmodel: ${model}\nprovider: openai\n--------\n` : "";
    return { exitCode: 0, stdout: APPROVED, stderr };
  });
});

afterEach(() => {
  runnerSpy?.mockRestore();
  process.chdir(cwd0);
  process.exitCode = exit0;
  for (const [k, v] of Object.entries(env0)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

async function reviewCard({ id, tier, reviewerModel = null }) {
  return withKarajanHome(home, async () => {
    execFileSync("git", ["-C", dir, "checkout", "-qb", `feat/${id}-${tier}`]);
    await savePlan(dir, {
      version: 2, planId: generatePlanId(), name: "backlog", task: "t", status: "ready", createdAt: new Date().toISOString(),
      hus: [{ id: `hu_${id}`, short_id: id, title: `Card ${id}`, status: "running", complexity: { tier, reason: "test" } }],
    });
    fs.writeFileSync(path.join(dir, "README.md"), `change for ${id}\n`);
    execFileSync("git", ["-C", dir, "add", "README.md"]);
    const config = {
      projectDir: dir, coder: "claude", reviewer: "codex",
      roles: { coder: { provider: "claude", model: null }, reviewer: { provider: "codex", model: reviewerModel } },
    };
    const record = await reviewGateCommand({ config, flags: { staged: true, sonar: false } });
    return { record, args: runnerSpy.mock.calls[0]?.[1] ?? [], usage: readUsage(thisMonth(), { home }) };
  });
}

describe("kj review reviewer model by card tier (HU-5414)", () => {
  it.each([
    ["trivial", "gpt-6.1-terra"],
    ["standard", "gpt-6.1-terra"],
    ["deep", "gpt-6.2-sol"],
  ])("reviews a %s card with codex %s and records it in usage", async (tier, expectedModel) => {
    const { record, args, usage } = await reviewCard({ id: "HU-901", tier });
    expect(record).toMatchObject({ verdict: "approved", reviewer: "codex" });
    expect(modelArg(args)).toBe(expectedModel);
    expect(usage).toContainEqual(expect.objectContaining({ provider: "codex", role: "reviewer", model: expectedModel }));
  });

  it.each([
    ["trivial", "gpt-6.2-astra"],
    ["deep", "gpt-6.1-terra"],
  ])("lets a hand-set roles.reviewer.model win over a %s card's tier", async (tier, manual) => {
    const { record, args, usage } = await reviewCard({ id: "HU-903", tier, reviewerModel: manual });
    expect(record).toMatchObject({ verdict: "approved", reviewer: "codex" });
    expect(modelArg(args)).toBe(manual);
    expect(usage).toContainEqual(expect.objectContaining({ provider: "codex", role: "reviewer", model: manual }));
  });
});
