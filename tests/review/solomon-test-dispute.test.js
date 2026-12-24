// HU-5923 (ADR 0090): Solomon test-dispute arbitration and human ruling recommendation validation.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arbitrateTestDispute, runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const CARD_ID = "HU-5923";
const TEST = "tests/feature.test.js";
const TEST_V1 = "import { expect, it } from 'vitest';\nit('MARKER_RED_V1', () => { expect(false).toBe(true); });\n";

let dir;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const arbCfg = () => ({ projectDir: dir, roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "gemini" } } });
const agentsUp = async () => ["claude", "codex", "gemini"].map((name) => ({ name, available: true }));
const noopLogger = { info() {}, warn() {}, error() {} };

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-solomon-test-dispute-"))); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("arbitrateTestDispute symlink guard and human ruling recommendation validation", () => {
  it.each([
    ["host", "codex", "codex"],
    ["coder", "claude", "codex"],
  ])("marks the declared %s backup that arbitrates a test dispute", async (_role, backup, host) => {
    put(TEST, TEST_V1);
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, files: [{ path: TEST, sha256: sha(TEST_V1) }] }));
    const config = { roles: { coder: { provider: "claude" }, solomon: { fallback: { provider: backup } } } };
    const createAgentFn = vi.fn(() => ({ reviewTask: async () => ({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_RULING" }) }) }));
    const result = await arbitrateTestDispute({
      config, logger: noopLogger, projectDir: dir, card: { huId: CARD_ID },
      dispute: { target: TEST, position: "MARKER_POSITION", by: "claude" }, hostAgent: host, createAgentFn,
      detectAgents: async () => ["claude", "codex"].map((name) => ({ name, available: true })),
    });
    expect(result.solomon).toBe(backup);
    expect(result.same_ai).toEqual(expect.any(String));
    expect(result.same_ai).not.toBe("");
  });

  it.each([true, false])("marks a single agent but not an independent arbiter (single agent: %s)", async (single) => {
    put(TEST, TEST_V1);
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({ card: CARD_ID, files: [{ path: TEST, sha256: sha(TEST_V1) }] }));
    const config = single
      ? { panel: { single_agent: true }, roles: { coder: { provider: "claude" }, reviewer: { provider: "claude" }, solomon: { provider: "claude" } } }
      : arbCfg();
    const result = await arbitrateTestDispute({
      config, logger: noopLogger, projectDir: dir, card: { huId: CARD_ID },
      dispute: { target: TEST, position: "MARKER_POSITION", by: "claude" }, hostAgent: "claude",
      createAgentFn: () => ({ reviewTask: async () => ({ ok: true, output: JSON.stringify({ ruling: "reject", reasoning: "MARKER_RULING" }) }) }),
      detectAgents: single ? async () => [{ name: "claude", available: true }] : agentsUp,
    });
    expect(result.solomon).toBe(single ? "claude" : "gemini");
    if (single) expect(result.same_ai).toEqual(expect.any(String));
    else expect(result).not.toHaveProperty("same_ai");
  });

  it("never reads or sends a contract test whose file or parent folder is a symlink outside the project, rejecting with the path and skipping the agent", async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-arb-outside-")));
    try {
      const outsideFile = path.join(outside, "escaped.test.js");
      const outsideSub = path.join(outside, "sub");
      fs.writeFileSync(outsideFile, "MARKER_OUTSIDE_FILE_BODY\n");
      fs.mkdirSync(outsideSub, { recursive: true });
      fs.writeFileSync(path.join(outsideSub, "nested.test.js"), "MARKER_OUTSIDE_DIR_BODY\n");
      fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(dir, "tests/sym.test.js"));
      fs.symlinkSync(outsideSub, path.join(dir, "tests/linked"), "dir");
      put(".karajan/harness/test-contract/HU-SYM1.json", JSON.stringify({ card: "HU-SYM1", files: [{ path: "tests/sym.test.js", sha256: sha("x") }] }));
      put(".karajan/harness/test-contract/HU-SYM2.json", JSON.stringify({ card: "HU-SYM2", files: [{ path: "tests/linked/nested.test.js", sha256: sha("x") }] }));
      const createAgentFn = vi.fn(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_NO_RUN" }) })) }));
      await expect(arbitrateTestDispute({
        config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: "HU-SYM1" },
        dispute: { against: "tester", target: "tests/sym.test.js", position: "MARKER_POS", by: "claude" },
        hostAgent: "claude", createAgentFn, detectAgents: agentsUp,
      })).rejects.toThrow("tests/sym.test.js");
      await expect(arbitrateTestDispute({
        config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: "HU-SYM2" },
        dispute: { against: "tester", target: "tests/linked/nested.test.js", position: "MARKER_POS", by: "claude" },
        hostAgent: "claude", createAgentFn, detectAgents: agentsUp,
      })).rejects.toThrow("tests/linked/nested.test.js");
      expect(createAgentFn).not.toHaveBeenCalled();
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it("refuses a human ruling with a missing, non-string or blank recommendation in both review and test arbitrations, and returns a trimmed one when valid", async () => {
    const diff = "diff --git a/src/a.js b/src/a.js\n+export const MARKER_ARB = 1;\n";
    await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [{ id: "R-1", severity: "medium", description: "MARKER_ISSUE" }] });
    put("tests/ok.test.js", "expect(1).toBe(1);\n");
    put(".karajan/harness/test-contract/HU-HUM.json", JSON.stringify({ card: "HU-HUM", files: [{ path: "tests/ok.test.js", sha256: sha("expect(1).toBe(1);\n") }] }));
    const agentWith = (reply) => () => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify(reply) })) });
    const runRev = (reply) => runSolomonArbitration({
      diff, position: "MARKER_POS", config: arbCfg(), logger: noopLogger, projectDir: dir,
      hostAgent: "claude", createAgentFn: agentWith(reply), detectAgents: agentsUp,
    });
    const runTest = (reply) => arbitrateTestDispute({
      config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: "HU-HUM" },
      dispute: { against: "tester", target: "tests/ok.test.js", position: "MARKER_POS", by: "claude" },
      hostAgent: "claude", createAgentFn: agentWith(reply), detectAgents: agentsUp,
    });
    const badReplies = [
      { ruling: "human", reasoning: "MARKER_MISSING" },
      { ruling: "human", reasoning: "MARKER_NOT_STR", recommendation: 123 },
      { ruling: "human", reasoning: "MARKER_BLANKS", recommendation: "   \t\n " },
    ];
    for (const reply of badReplies) {
      await expect(runRev(reply)).rejects.toThrow(/parseable|recommendation|human/i);
      await expect(runTest(reply)).rejects.toThrow(/parseable|recommendation|human/i);
    }
    const valid = { ruling: "human", reasoning: "MARKER_OK", recommendation: "  MARKER_TRIMMED_REC  " };
    const revOk = await runRev(valid);
    const testOk = await runTest(valid);
    expect(revOk.recommendation).toBe("MARKER_TRIMMED_REC");
    expect(testOk.recommendation).toBe("MARKER_TRIMMED_REC");
  });

  it("arbitrateTestDispute sends only contract tests (never outside paths) and refuses new_approach", async () => {
    put(TEST, TEST_V1);
    put(`.karajan/harness/test-contract/${CARD_ID}.json`, JSON.stringify({
      card: CARD_ID, tester: { provider: "gemini", model: "gemini-3-pro", source: "solomon" }, ranBy: "gemini",
      files: [{ path: TEST, sha256: sha(TEST_V1) }], red: "verified", at: "2026-12-20T00:00:00.000Z",
    }));
    put("notes/outside.txt", "MARKER_OUTSIDE_CONTENT\n");
    const prompts = [];
    const mkAgent = (reply) => vi.fn(() => ({ reviewTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); return { ok: true, output: JSON.stringify(reply) }; }) }));
    const okRes = await arbitrateTestDispute({
      config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: CARD_ID },
      dispute: { against: "tester", target: "notes/outside.txt", position: "MARKER_CODER_ARG", by: "claude" },
      hostAgent: "claude", createAgentFn: mkAgent({ ruling: "approve", reasoning: "MARKER_FIX_IT" }), detectAgents: agentsUp,
    });
    const bad = arbitrateTestDispute({
      config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: CARD_ID },
      dispute: { against: "tester", target: TEST, position: "MARKER_CODER_ARG", by: "claude" },
      hostAgent: "claude", createAgentFn: mkAgent({ ruling: "new_approach", reasoning: "MARKER_NO" }), detectAgents: agentsUp,
    });
    expect(okRes).toEqual({ ruling: "approve", reasoning: "MARKER_FIX_IT", recommendation: undefined, solomon: "gemini" });
    expect(prompts[0]).toContain("MARKER_CODER_ARG");
    expect(prompts[0]).toContain(TEST);
    expect(prompts[0]).not.toContain("MARKER_OUTSIDE_CONTENT");
    await expect(bad).rejects.toThrow(/new_approach/);
  });

  it("rejects and never calls the agent when the card has no recorded contract or its contract has no files", async () => {
    put("tests/a.test.js", "expect(1).toBe(1);\n");
    put(".karajan/harness/test-contract/HU-EMPTY.json", JSON.stringify({ card: "HU-EMPTY", files: [] }));
    const createAgentFn = vi.fn(() => ({ reviewTask: vi.fn(async () => ({ ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_NO_RUN" }) })) }));
    await expect(arbitrateTestDispute({
      config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: "HU-NO-CONTRACT" },
      dispute: { against: "tester", target: "tests/a.test.js", position: "MARKER_POS", by: "claude" },
      hostAgent: "claude", createAgentFn, detectAgents: agentsUp,
    })).rejects.toThrow();
    await expect(arbitrateTestDispute({
      config: arbCfg(), logger: noopLogger, projectDir: dir, card: { huId: "HU-EMPTY" },
      dispute: { against: "tester", target: "tests/a.test.js", position: "MARKER_POS", by: "claude" },
      hostAgent: "claude", createAgentFn, detectAgents: agentsUp,
    })).rejects.toThrow();
    expect(createAgentFn).not.toHaveBeenCalled();
  });
});
