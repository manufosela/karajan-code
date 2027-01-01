import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const reviewer = vi.fn();
vi.mock("../../src/agents/index.js", () => ({ createAgent: () => ({ reviewTask: reviewer }) }));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectHostAgent: () => "claude",
  detectAvailableAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
}));
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { diffHash, loadVerdict } from "../../src/review/verdict-store.js";

describe("HU-6401 range history review", () => {
  let dir, cwd;
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...args], { encoding: "utf8", env: isolatedGitEnv() });
  const commit = (text, message) => {
    fs.writeFileSync(path.join(dir, "R"), text);
    git("add", "R");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD").trim();
  };
  const answer = (approved, issues = [], notes = []) => ({ ok: true, output: JSON.stringify({ approved, blocking_issues: issues.map((issue) => ({ category: "correctness", suggested_fix: "Fix the defect", ...issue })), non_blocking_suggestions: notes, summary: "MARKER_REVIEW", confidence: 0.9 }) });
  const review = (a, b) => reviewGateCommand({ config: { projectDir: dir, roles: { reviewer: { provider: "codex" } }, review_gate: { sonar: false } }, flags: { range: `${a}^..${b}` } });
  beforeEach(() => {
    cwd = process.cwd();
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-fixed-history-")));
    vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(dir, "privacy.yml"));
    git("init", "-q", "-b", "main");
    commit("export const value = 0;\n", "base");
    process.chdir(dir);
    reviewer.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    process.chdir(cwd);
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("identifies the final net diff and makes fixed functional defects notes while history hazards still block", async () => {
    const a = commit("export const value = 'MARKER_BROKEN';\n", "feat: broken");
    const b = commit("export const value = 'MARKER_FIXED';\n", "fix: value");
    reviewer.mockResolvedValue(answer(true));
    await review(a, b);
    const prompt = reviewer.mock.calls[0][0].prompt;
    expect(prompt).toContain("MARKER_BROKEN");
    expect(prompt).toContain("MARKER_FIXED");
    expect(prompt).toMatch(/(?:net diff|diff above)[\s\S]{0,180}(?:final|end of (?:the )?range)/i);
    expect(prompt).toMatch(/(?:fixed|no longer|not (?:present|in)|undone)[\s\S]{0,180}(?:note|non.blocking)/i);
    expect(prompt).toMatch(/(?:history|historical)[\s\S]{0,180}(?:block|reject)/i);
  });

  it("explains that an empty net diff retains none of the first commit and only history hazards block", async () => {
    const a = commit("export const value = 'MARKER_UNDONE';\n", "feat: change");
    const b = commit("export const value = 0;\n", "fix: undo");
    reviewer.mockResolvedValue(answer(true));
    await review(a, b);
    const prompt = reviewer.mock.calls[0][0].prompt;
    expect(prompt).toContain("MARKER_UNDONE");
    expect(prompt).toMatch(/net diff[^\n]*empty/i);
    expect(prompt).toMatch(/(?:only|solely)[\s\S]{0,180}(?:history|historical)[\s\S]{0,180}(?:block|reject)/i);
  });

  it("stores approval bound to the whole range when the reviewer notes only an already fixed defect", async () => {
    const a = commit("export const value = 'MARKER_BROKEN';\n", "feat: broken");
    const b = commit("export const value = 'MARKER_FIXED';\n", "fix: value");
    reviewer.mockImplementation(async ({ prompt }) => answer(
      /(?:fixed|no longer|undone)[\s\S]{0,180}(?:note|non.blocking)/i.test(prompt),
      /(?:fixed|no longer|undone)[\s\S]{0,180}(?:note|non.blocking)/i.test(prompt) ? [] : [{ id: "R-1", severity: "high", file: "R", line: 1, description: "MARKER_FIXED_DEFECT" }],
      ["MARKER_FIXED_DEFECT"],
    ));
    const result = await review(a, b);
    const saved = await loadVerdict(dir, diffHash(git("diff", `${a}^..${b}`)));
    expect(result.verdict).toBe("approved");
    expect(saved).toMatchObject({ verdict: "approved", range: { from: git("rev-parse", `${a}^`).trim(), to: b } });
    expect(process.exitCode).toBe(0);
  });

  it("keeps a reviewer finding on the final state blocking", async () => {
    const a = commit("export const value = 'MARKER_BROKEN';\n", "feat: broken");
    const b = commit("export const value = 'MARKER_STILL_BROKEN';\n", "feat: still broken");
    reviewer.mockResolvedValue(answer(false, [{ id: "R-1", severity: "high", file: "R", line: 1, description: "MARKER_FINAL_DEFECT" }]));
    const result = await review(a, b);
    expect(result.verdict).toBe("rejected");
    expect(JSON.stringify(result.issues)).toContain("MARKER_FINAL_DEFECT");
  });
});
