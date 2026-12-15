// HU-5722 (PR #5724): the coder's and the reviewer's loop-stop reports come from the panel as kj notebook resolves it
// (resolveRole), each run with its role's model; Solomon's comes from the arbiter kj solomon picked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeLoopReports } from "../../src/review/loop-stop-reports.js";

let projectDir;
beforeEach(() => { projectDir = mkdtempSync(join(tmpdir(), "kj-loop-panel-")); });
afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

/** Who was asked each report, and the model its run config gives that role. */
async function askedPanel(config) {
  const asked = {};
  const createAgentFn = (provider, runConfig) => ({
    reviewTask: async ({ role }) => {
      asked[role] = { provider, model: runConfig.roles?.[role]?.model ?? null };
      return { ok: true, output: `Way forward: ${role}\nDepartures: none` };
    },
  });
  await writeLoopReports({ contract: "c", loop: [], position: "p", shown: "d", hash: "0123456789abcdef", solomon: "agy", config, projectDir, createAgentFn });
  return asked;
}

describe("loop-stop reports: the panel as kj notebook resolves it (HU-5722)", () => {
  it("runs the coder's and the reviewer's report on the provider and model their prefixed role model names, over the legacy keys", async () => {
    const roles = { coder: { model: "codex/gpt-5.4" }, reviewer: { model: "claude/claude-sonnet-4-6" }, solomon: { provider: "agy" } };
    expect(await askedPanel({ coder: "claude", reviewer: "codex", roles })).toEqual({
      solomon: { provider: "agy", model: null },
      coder: { provider: "codex", model: "gpt-5.4" },
      reviewer: { provider: "claude", model: "claude-sonnet-4-6" },
    });
  });

  it("refuses loudly, naming the role and its key, when the panel has no reviewer", async () => {
    await expect(askedPanel({ roles: { coder: { provider: "claude" } } })).rejects.toThrow(/the reviewer of the panel: set roles\.reviewer\.provider/);
  });
});
