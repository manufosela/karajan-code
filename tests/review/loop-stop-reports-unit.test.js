// HU-5722: the loop-stop reports module on its own: no card, no contract; one failing agent names itself and keeps nothing.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loopContract, writeLoopReports } from "../../src/review/loop-stop-reports.js";

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "kj-loop-unit-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" } } };
const base = { contract: "C", loop: [], position: "P", shown: "D", hash: "a".repeat(64), solomon: "agy", config, logger: null };
const agentReplying = (replies) => (provider) => ({ reviewTask: vi.fn(async () => replies[provider]) });

describe("loop-stop reports (HU-5722)", () => {
  it("has no contract for a branch with no card", () => {
    expect(loopContract({ projectDir: dir, card: null, logger: null })).toBeNull();
  });

  it("keeps the three reports in .karajan/reviews/reports", async () => {
    const ok = (text) => ({ ok: true, output: text });
    const createAgentFn = agentReplying({ agy: ok("S-TEXT"), claude: ok("C-TEXT"), codex: ok("R-TEXT") });
    const { reports, file } = await writeLoopReports({ ...base, projectDir: dir, createAgentFn });
    expect(reports.map((r) => r.role)).toEqual(["solomon", "coder", "reviewer"]);
    expect(file.startsWith(join(".karajan", "reviews", "reports"))).toBe(true);
    expect(existsSync(join(dir, file))).toBe(true);
  });

  it("names the failing agent and keeps nothing", async () => {
    const ok = { ok: true, output: "x" };
    const createAgentFn = agentReplying({ agy: ok, claude: ok, codex: { ok: false, error: "503" } });
    await expect(writeLoopReports({ ...base, projectDir: dir, createAgentFn })).rejects.toThrow(/reviewer report failed: codex failed: 503/);
    expect(existsSync(join(dir, ".karajan", "reviews", "reports"))).toBe(false);
  });
});
