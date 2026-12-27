// HU-6104: review gate passes recorded coder runs and ownDiffShown to runOneShotReview, and stops on an unreadable record.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const agentReview = vi.fn();
const pregateMock = vi.fn();
vi.mock("../../src/agents/index.js", () => ({ createAgent: (who) => ({ reviewTask: (...a) => agentReview(who, ...a) }) }));
vi.mock("../../src/utils/agent-detect.js", () => ({
  detectHostAgent: () => "codex",
  detectAvailableAgents: async () => ["claude", "codex", "agy"].map((name) => ({ name, available: true })),
}));
vi.mock("../../src/utils/tool-governor.js", async (orig) => ({ ...(await orig()), acquireToolLock: async () => ({ release: () => {} }) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: (...a) => pregateMock(...a) }));

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { recordCoderRun } from "../../src/hu/coder-runs.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";

const CLAUDE = "claude-sonnet-5-5-high";
const CARD = "HU-6104";
const APPROVED = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK_HU6104", confidence: 0.9 });

describe("HU-6104: review gate passes coder runs and ownDiffShown", () => {
  let dir, cwd0, exit0;
  const g = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
  const writeFile = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const put = (files, msg) => {
    for (const [f, text] of Object.entries(files)) { writeFile(f, text); g("add", f); }
    g("commit", "-qm", msg);
    return g("rev-parse", "HEAD").trim();
  };
  const stage = (rel, text) => { writeFile(rel, text); g("add", rel); };
  const cfg = (coderModel = null) => ({
    projectDir: dir,
    roles: { coder: { provider: "agy", ...(coderModel ? { model: coderModel } : {}) }, reviewer: { provider: "claude" } },
  });
  const rg = (flags, coderModel = null) => reviewGateCommand({ config: cfg(coderModel), flags });

  beforeEach(async () => {
    cwd0 = process.cwd();
    exit0 = process.exitCode;
    process.exitCode = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-coder-runs-")));
    vi.stubEnv("KJ_PLANS_DIR", path.join(dir, ".karajan", "plans"));
    vi.stubEnv("KJ_PRIVACY_CONFIG", path.join(dir, "no-privacy.yml"));
    g("init", "-q", "-b", "main");
    put({ ".gitignore": ".karajan/\n", "src/x.js": "export const x = 0;\n" }, "base");
    g("checkout", "-qb", `feat/${CARD}-agy-models`);
    await savePlan(dir, { planId: "p1", version: 2, hus: [{ id: CARD, short_id: CARD, title: "Agy models", status: "running" }] });
    seedRagLedger(dir, ["src/x.js"]);
    agentReview.mockReset().mockResolvedValue({ ok: true, output: APPROVED });
    pregateMock.mockReset().mockImplementation(async ({ stagedFiles }) => ({
      available: true, projectKey: "k", blocking: [], advisory: [], totalProject: 0, covered: stagedFiles, uncovered: [],
    }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd0);
    process.exitCode = exit0;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("judges the reviewer against recorded coder runs rather than the declared coder on --staged", async () => {
    recordCoderRun(dir, CARD, { provider: "agy", model: CLAUDE });
    stage("src/x.js", "export const x = 1;\n");

    const res = await rg({ staged: true });
    expect(res).toMatchObject({ verdict: "approved", reviewer: "agy" });
    expect(agentReview).toHaveBeenCalledTimes(1);
    expect(agentReview.mock.calls[0][0]).toBe("agy");
  });

  it("falls back to the declared coder when the card has no recorded run", async () => {
    stage("src/x.js", "export const x = 1;\n");

    expect(await rg({ staged: true })).toMatchObject({ verdict: "approved", reviewer: "claude" });
    expect(await rg({ staged: true }, CLAUDE)).toMatchObject({ verdict: "approved", reviewer: "agy" });
    expect(agentReview.mock.calls.map((c) => c[0])).toEqual(["claude", "agy"]);
  });

  it("stops kj review with an error naming the unreadable coder-runs file and calls no reviewer", async () => {
    const file = path.join(dir, ".karajan", "traces", "coder-runs", `${CARD}.json`);
    writeFile(path.relative(dir, file), "{not-json");
    stage("src/x.js", "export const x = 1;\n");

    await expect(rg({ staged: true })).rejects.toThrow(file);
    expect(agentReview).not.toHaveBeenCalled();
  });

  it("still passes ownDiffShown next to coders for a range whose fix undoes the rejected commit", async () => {
    recordCoderRun(dir, CARD, { provider: "agy", model: CLAUDE });
    const a = put({ "src/x.js": "export const x = 1;\n" }, "feat: x");
    const b = put({ "src/x.js": "export const x = 0;\n" }, "fix: restore x");
    await saveVerdict(dir, g("diff", `${a}^..${a}`), { verdict: "rejected", reviewer: "codex", issues: [] });
    await saveVerdict(dir, g("diff", `${b}^..${b}`), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/x.js"] } });

    const res = await rg({ range: `${a}^..${b}` });
    expect(res).toMatchObject({ verdict: "approved", reviewer: "agy" });
    expect(agentReview).toHaveBeenCalledTimes(1);
    expect(agentReview.mock.calls[0][0]).toBe("agy");
  });
});
