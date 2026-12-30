import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/review/diff-tests-gate.js", () => ({ diffTestsGate: vi.fn(async () => ({ rejection: null, note: null })) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({ ...(await orig()), runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "MARKER_SONAR", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectHostAgent: () => "claude", detectAvailableAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })) }));
const [{ createAgent }, { reviewGateCommand }] = await Promise.all([import("../../src/agents/index.js"), import("../../src/commands/review-gate.js")]);
let fx;
beforeEach(async () => { fx = await setupPrCycleFixture(); });
afterEach(() => fx.cleanup());

it("staged review supplies base rules when the staged diff edits them", async () => {
  const file = ".karajan/review-rules.md", prompts = [];
  fx.git("checkout", "main");
  fx.put(file, "MARKER_BASE_RULE\n"); fx.git("add", "-f", file); fx.git("commit", "-qm", "base rules"); fx.git("push", "-q", "origin", "main");
  fx.git("checkout", "feat/HU-5937-pr"); fx.git("merge", "-q", "main");
  fx.put(file, "MARKER_EDITED_RULE\n"); fx.git("add", "-f", file);
  createAgent.mockImplementation(() => ({ reviewTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); return { ok: true, output: JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "MARKER_OK", confidence: 0.9 }) }; }) }));
  await reviewGateCommand({ config: fx.cfg(), logger: fx.logger, flags: { staged: true } });
  expect(prompts).toHaveLength(1);
  expect(prompts[0].split("Git diff:")[0]).toContain("MARKER_BASE_RULE");
  expect(prompts[0].split("Git diff:")[0]).not.toContain("MARKER_EDITED_RULE");
  expect(prompts[0]).toMatch(/base branch/i);
  expect(prompts[0]).toMatch(/(?:edit|chang)/i);
});
