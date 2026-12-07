// HU-5530: pins the arbiter's two failure answers across the split into steps.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const DIFF = "diff --git a/x.js b/x.js\n+const ok = true;\n";
const detectAgents = async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true }));

let dir;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sol-steps-"));
  await saveVerdict(dir, DIFF, { verdict: "rejected", reviewer: "codex", issues: [{ id: "C1", category: "style" }] });
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const arbitrate = (answer) => runSolomonArbitration({
  diff: DIFF, position: "p", config: {}, projectDir: dir, hostAgent: "claude", detectAgents,
  createAgentFn: () => ({ reviewTask: async () => answer }),
});

describe("runSolomonArbitration: the arbiter's failures", () => {
  it("refuses a ruling that is neither approve nor reject", async () => {
    await expect(arbitrate({ ok: true, output: '{"ruling":"maybe"}' }))
      .rejects.toThrow("solomon gemini returned no parseable ruling");
  });

  it("says there is no other arbiter when the only third AI fails", async () => {
    await expect(arbitrate({ ok: false, error: "dead tier" }))
      .rejects.toThrow(/solomon gemini failed: dead tier\nNo other agent CLI .*reviewers "codex"/);
  });
});
