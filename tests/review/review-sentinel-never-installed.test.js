// HU-5920: when `kj review` checks the Sentinel in a never-installed checkout,
// it still fails but says the Sentinel is not installed and names `kj sentinel install`,
// never that it was modified outside `kj harden`. When local settings exist but lost
// kj hooks, tampering is still reported.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const reviewMock = vi.fn();
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: async () => ({ available: true, projectKey: "MARKER_SONAR_HU5920", blocking: [], advisory: [], totalProject: 0, covered: ["a.js"], uncovered: [] }),
}));
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";

const NOT_INSTALLED_RE = /(not installed|no (est[aá] )?instalad|no sentinel)/i;
const TAMPERED_RE = /modificados? fuera de kj harden|modified outside kj harden|tamper|manipulad|does not match the templates/i;

describe("kj review Sentinel check when never installed vs tampered (HU-5920)", () => {
  let tmp, mainDir;
  const cwd0 = process.cwd();

  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });

  const seedStagedDiff = (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.js"), "export const marker = 'MARKER_AFTER_HU5920';\n");
    git(cwd, "add", "a.js");
    return git(cwd, "diff", "--cached");
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-review-hu5920-")));
    mainDir = path.join(tmp, "main");
    fs.mkdirSync(mainDir, { recursive: true });
    git(mainDir, "init", "-q", "-b", "main");
    git(mainDir, "config", "user.email", "t@t");
    git(mainDir, "config", "user.name", "t");
    fs.writeFileSync(path.join(mainDir, "a.js"), "export const marker = 'MARKER_BEFORE_HU5920';\n");
    fs.mkdirSync(path.join(mainDir, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(mainDir, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo MARKER_TEAM_HOOK" }] }] } }),
    );
    git(mainDir, "add", ".");
    git(mainDir, "commit", "-qm", "base");
    reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "MARKER_DIFF_HASH", summary: "" });
  });

  afterEach(() => {
    process.chdir(cwd0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("rejects in a never-installed checkout saying Sentinel is not installed and naming kj sentinel install", async () => {
    seedStagedDiff(mainDir);
    process.chdir(mainDir);

    const withoutHarness = await reviewGateCommand({ config: { projectDir: mainDir }, flags: { staged: true } });
    expect(withoutHarness).toMatchObject({ verdict: "rejected", reviewer: "rag-first" });
    expect(withoutHarness.issues[0].description).toMatch(NOT_INSTALLED_RE);
    expect(withoutHarness.issues[0].description).toContain("kj sentinel install");
    expect(withoutHarness.issues[0].description).not.toMatch(TAMPERED_RE);
    expect(reviewMock).not.toHaveBeenCalled();

    fs.mkdirSync(path.join(mainDir, ".karajan", "harness"), { recursive: true });
    fs.writeFileSync(path.join(mainDir, ".karajan", "harness", "rag-active-card.json"), "{}\n");
    const withEmptyHarness = await reviewGateCommand({ config: { projectDir: mainDir }, flags: { staged: true } });
    expect(withEmptyHarness).toMatchObject({ verdict: "rejected", reviewer: "rag-first" });
    expect(withEmptyHarness.issues[0].description).toMatch(NOT_INSTALLED_RE);
    expect(withEmptyHarness.issues[0].description).toContain("kj sentinel install");
    expect(withEmptyHarness.issues[0].description).not.toMatch(TAMPERED_RE);
  });

  it("rejects in a never-installed lane on both --staged and --check without claiming tampering", async () => {
    const laneDir = path.join(tmp, "lane");
    git(mainDir, "worktree", "add", "-q", "-b", "feat/hu5920-lane", laneDir);
    const diff = seedStagedDiff(laneDir);
    fs.mkdirSync(path.join(laneDir, ".karajan", "harness"), { recursive: true });
    fs.writeFileSync(path.join(laneDir, ".karajan", "harness", "rag-active-card.json"), "{}\n");
    process.chdir(laneDir);

    const laneCfg = { projectDir: laneDir, method_gates: { card_first: "warn" } };
    const stagedRes = await reviewGateCommand({ config: laneCfg, flags: { staged: true } });
    expect(stagedRes).toMatchObject({ verdict: "rejected", reviewer: "rag-first" });
    expect(stagedRes.issues[0].description).toMatch(NOT_INSTALLED_RE);
    expect(stagedRes.issues[0].description).toContain("kj sentinel install");
    expect(stagedRes.issues[0].description).not.toMatch(TAMPERED_RE);

    const sonar = { ran: true, projectKey: "MARKER_SONAR_HU5920", covered: ["a.js"], uncovered: [], blocking: 0, advisory: 0, mode: "pass" };
    await saveVerdict(laneDir, diff, { verdict: "approved", reviewer: "codex", issues: [], sonar, rag: { mode: "pass", covered: ["a.js"], uncovered: [], twinsUntouched: [] } });
    const checkRes = await reviewGateCommand({ config: laneCfg, flags: { check: true } });
    expect(checkRes.ok).toBe(false);
    expect(checkRes.reason).toMatch(NOT_INSTALLED_RE);
    expect(checkRes.reason).toContain("kj sentinel install");
    expect(checkRes.reason).not.toMatch(TAMPERED_RE);
  });

  it("still reports tampering in kj review when local Claude settings exist but lost the kj hooks", async () => {
    installSentinelHooks({ projectDir: mainDir, logger: { info() {}, warn() {} } });
    fs.writeFileSync(path.join(mainDir, ".claude", "settings.local.json"), JSON.stringify({ hooks: {} }));
    const diff = seedStagedDiff(mainDir);
    process.chdir(mainDir);

    const stagedRes = await reviewGateCommand({ config: { projectDir: mainDir }, flags: { staged: true } });
    expect(stagedRes).toMatchObject({ verdict: "rejected", reviewer: "rag-first" });
    expect(stagedRes.issues[0].description).toMatch(TAMPERED_RE);
    expect(stagedRes.issues[0].description).not.toMatch(NOT_INSTALLED_RE);

    const sonar = { ran: true, projectKey: "MARKER_SONAR_HU5920", covered: ["a.js"], uncovered: [], blocking: 0, advisory: 0, mode: "pass" };
    await saveVerdict(mainDir, diff, { verdict: "approved", reviewer: "codex", issues: [], sonar, rag: { mode: "pass", covered: ["a.js"], uncovered: [], twinsUntouched: [] } });
    const checkRes = await reviewGateCommand({ config: { projectDir: mainDir }, flags: { check: true } });
    expect(checkRes.ok).toBe(false);
    expect(checkRes.reason).toMatch(TAMPERED_RE);
    expect(checkRes.reason).not.toMatch(NOT_INSTALLED_RE);
  });
});
