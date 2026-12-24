// HU-5675: the chain of roles.solomon.fallback, as solomonBackups walks it and as each backup's agent resolves its model.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAgent } from "../../src/agents/index.js";
import { MAX_CHAIN_LINKS } from "../../src/brain/role-fallback-chain.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { solomonBackups } from "../../src/review/solomon-backups.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const chain = (providers) => providers.reduceRight((fallback, provider) => ({ provider, model: `m-${provider}`, ...(fallback ? { fallback } : {}) }), undefined);
const configOf = (providers) => ({ roles: { solomon: { provider: "agy", fallback: chain(providers) } } });
const scope = { hostAgent: "claude", reviewers: ["codex"] };

describe("solomonBackups (HU-5675)", () => {
  it("yields nothing without a configured fallback", () => {
    expect([...solomonBackups({ roles: { solomon: { provider: "agy" } } }, scope)]).toEqual([]);
  });

  it("yields each link in order with its model, null when it pins none", () => {
    const config = { roles: { solomon: { fallback: { provider: "a", fallback: { provider: "b", model: "mb" } } } } };
    expect([...solomonBackups(config, scope)]).toEqual([{ provider: "a", model: null }, { provider: "b", model: "mb" }]);
  });

  it("uses declared brain and reviewer backups in order and warns about each", () => {
    const logger = { warn: vi.fn() };
    const out = [...solomonBackups(configOf(["claude", "codex", "opencode"]), { ...scope, logger })];
    expect(out.map((l) => l.provider)).toEqual(["opencode", "claude", "codex"]);
    expect(logger.warn.mock.calls[0][0]).toMatch(/claude.*brain/);
    expect(logger.warn.mock.calls[1][0]).toMatch(/codex.*reviewer/);
  });

  it("stops after MAX_CHAIN_LINKS links, including a repeated agent", () => {
    const names = Array.from({ length: MAX_CHAIN_LINKS + 2 }, (_, i) => `b${i}`);
    const out = [...solomonBackups(configOf(["claude", ...names]), scope)];
    expect(out).toHaveLength(MAX_CHAIN_LINKS);
  });
});

describe("the model each arbiter runs on, as its agent resolves it (HU-5675)", () => {
  const DIFF = "diff --git a/x.js b/x.js\n+const ok = true;\n";
  const RATE_LIMIT = { ok: false, error: "429 rate limit exceeded" };
  const answers = { agy: RATE_LIMIT, opencode: RATE_LIMIT, kimi: { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "r" }) } };

  it("runs a reviewer as a declared backup and marks the saved ruling", async () => {
    const projectDir = mkdtempSync(join(tmpdir(), "kj-sol-bias-"));
    try {
      await saveVerdict(projectDir, DIFF, { verdict: "rejected", reviewer: "codex", issues: [{ id: "C1", severity: "medium", category: "style", description: "naming" }] });
      const calls = [];
      const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy", fallback: { provider: "codex" } } } };
      const result = await runSolomonArbitration({ diff: DIFF, position: "p", config, logger: createNoopLogger(), projectDir, hostAgent: "claude", detectAgents: async () => [{ name: "agy", available: true }], createAgentFn: (who) => ({ reviewTask: async () => { calls.push(who); return who === "agy" ? RATE_LIMIT : { ok: true, output: JSON.stringify({ ruling: "approve", reasoning: "MARKER_HU5945" }) }; } }) }).catch((error) => error);
      expect(result).not.toBeInstanceOf(Error);
      expect(calls).toEqual(["agy", "codex"]);
      expect(result.solomon).toBe("codex");
      expect(result.record.arbitration.same_ai).toMatch(/codex.*reviewer/i);
    } finally { rmSync(projectDir, { recursive: true, force: true }); }
  });

  it("a backup naming no model runs on its provider's default, never the coder's coder_options.model; one naming a model, on it", async () => {
    const [projectDir, models] = [mkdtempSync(join(tmpdir(), "kj-sol-pin-")), []];
    await saveVerdict(projectDir, DIFF, { verdict: "rejected", reviewer: "codex", issues: [{ id: "C1", severity: "medium", category: "style", description: "naming" }] });
    const createAgentFn = (who, cfg) => { models.push([who, createAgent(who, cfg).getRoleModel("solomon")]); return { reviewTask: async () => answers[who] }; };
    const fallback = { provider: "opencode", fallback: { provider: "kimi", model: "k2" } };
    const config = { coder_options: { model: "coder-pin" }, roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy", fallback } } };
    const run = runSolomonArbitration({ diff: DIFF, position: "p", config, logger: createNoopLogger(), projectDir, hostAgent: "claude", createAgentFn, detectAgents: async () => [{ name: "agy", available: true }] });
    await expect(run.finally(() => rmSync(projectDir, { recursive: true, force: true }))).resolves.toMatchObject({ solomon: "kimi" });
    // The declared Solomon, pinning no model, still inherits the coder's, as before HU-5675.
    expect(models).toEqual([["agy", "coder-pin"], ["opencode", null], ["kimi", "k2"]]);
  });
});
