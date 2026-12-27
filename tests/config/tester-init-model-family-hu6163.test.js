// HU-6163 (part 2): tester (resolveTester, kj test) and kj init compare effectiveFamily / runningFamily, not only CLI names.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { CLAUDE_DEFAULT_MODEL } from "../../src/agents/claude-agent.js";
import { recordDeadModel } from "../../src/agents/dead-models.js";
import { createAgent } from "../../src/agents/index.js";
import { backupOptions, panelLines, panelRoles, proposeBackup, setBackup } from "../../src/commands/init-panel.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { resolveRole, resolveTester } from "../../src/config/role-resolver.js";
import { recordCoderRun } from "../../src/hu/coder-runs.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";

const CARD = "HU-6163";
const CLAUDE_PIN = "claude-sonnet-5-5";
const GEMINI_PIN = "gemini-3-pro";
const OLD_TEST = 'import { expect, it } from "vitest"; it("MARKER_HU6163_OLD", () => expect(1).toBe(2));\n';
const NEW_TEST = 'import { expect, it } from "vitest"; it("MARKER_HU6163_NEW", () => expect(1).toBe(2));\n';
const QUOTA = "You've hit your usage limit · resets 5pm";
const CARD_CTX = { huId: CARD, title: "model family", section: `## ${CARD}`, acceptanceTests: [{ type: "gherkin", content: "Then family" }] };

let repo, karajanHome, logger, exit0;
const put = (rel, text) => { mkdirSync(join(repo, rel, ".."), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
const contract = () => { const f = join(repo, `.karajan/harness/test-contract/${CARD}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; };
const role = (provider, model) => (model ? { provider, model } : { provider });
const agents = (...names) => names.map((name) => ({ name, available: true }));
const logsOf = (log, ...lvls) => lvls.flatMap((l) => log[l].mock.calls.flat()).map(String).join("\n");

const failingVitest = ({ args, cwd }) => {
  const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
  writeFileSync(out, JSON.stringify({
    testResults: [{ name: join(cwd, "tests/feature.test.js"), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: MARKER_RED"] }] }],
  }));
  return { exitCode: 1, output: "" };
};

async function runKjTest(roles, { panel, answers, retry = false, coderRuns = [] } = {}) {
  for (const run of coderRuns) recordCoderRun(repo, CARD, run);
  const calls = [];
  const deps = {
    resolveCardContext: vi.fn(async () => CARD_CTX),
    assertAgentsAvailable: vi.fn(),
    resolveRagContext: vi.fn(async () => null),
    pinnedCommands: vi.fn(async () => ({})),
    runTestFiles: vi.fn(failingVitest),
    takeCard: vi.fn(),
    createAgent: vi.fn((who, cfg) => {
      const model = createAgent(who, cfg).getRoleModel("tester");
      calls.push([who, model]);
      return {
        runTask: vi.fn(async () => {
          const reply = answers ? answers(who, model) : { ok: true, output: "done", exitCode: 0 };
          if (reply.ok) put("tests/feature.test.js", NEW_TEST);
          return reply;
        }),
      };
    }),
  };
  let taskFile;
  if (retry) {
    put("tests/feature.test.js", OLD_TEST);
    put("src/a.js", "export const a = 2;\n");
    put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({
      card: CARD, tester: { provider: "agy", model: null, source: "tester" }, ranBy: "agy",
      files: [{ path: "tests/feature.test.js", sha256: "0".repeat(64) }], red: "verified", at: "2026-01-01T00:00:00.000Z",
    }));
    taskFile = join(repo, ".karajan/findings.md");
    put(".karajan/findings.md", "MARKER_RETRY_HU6163\n");
  }
  const config = { projectDir: repo, ...(panel ? { panel } : {}), roles };
  const res = await testAuthorCommand({ config, logger, flags: { card: CARD, ...(retry ? { retry: true, taskFile } : {}) }, deps });
  return { res, calls, saved: contract(), warn: logsOf(logger, "warn") };
}

beforeEach(() => {
  exit0 = process.exitCode;
  repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-test-fam-")));
  karajanHome = mkdtempSync(join(tmpdir(), "kj-test-fam-home-"));
  vi.stubEnv("KARAJAN_HOME", karajanHome);
  logger = createNoopLoggerWithContext();
  git("init", "-q");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put("src/a.js", "export const a = 1;\n");
  put(".gitignore", ".karajan/\n");
  git("add", "-A");
  git("commit", "-qm", "init");
});

afterEach(() => {
  process.exitCode = exit0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
  rmSync(karajanHome, { recursive: true, force: true });
});

describe("resolveTester and resolveRole model family rules (HU-6163)", () => {
  it.each([
    ["same family via another CLI (tester)", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, { provider: "agy", model: CLAUDE_PIN, source: "tester" }],
    ["same family via another CLI (solomon)", { coder: role("claude"), solomon: role("agy", CLAUDE_PIN) }, { provider: "agy", model: CLAUDE_PIN, source: "solomon" }],
    ["same CLI on two known families", { coder: role("agy", GEMINI_PIN), tester: role("agy", CLAUDE_PIN) }, { provider: "agy", model: CLAUDE_PIN, source: "tester" }],
    ["same CLI on default gemini vs claude pin", { coder: role("agy"), solomon: role("agy", CLAUDE_PIN) }, { provider: "agy", model: CLAUDE_PIN, source: "solomon" }],
    ["no declared model keeps legacy solomon resolution", { coder: role("claude"), solomon: role("agy") }, { provider: "agy", model: null, source: "solomon" }],
  ])("accepts %s", (_label, roles, expected) => {
    const resolved = resolveTester({ roles });
    expect(resolved).toEqual(expected);
    expect(resolveRole({ roles }, "tester")).toEqual(resolved);
  });

  it.each([
    ["same CLI with unknown tester family", { coder: role("agy", GEMINI_PIN), tester: role("agy", "nebula-9") }, false],
    ["same CLI with unknown coder family", { coder: role("agy", "nebula-9"), tester: role("agy", CLAUDE_PIN) }, false],
    ["same CLI with same gemini family", { coder: role("agy", GEMINI_PIN), tester: role("agy", "gemini-2.5-pro") }, false],
    ["same CLI when dead claude pin falls back to gemini", { coder: role("agy", GEMINI_PIN), tester: role("agy", CLAUDE_PIN) }, true],
    ["same CLI when incompatible alias falls back to gemini", { coder: role("agy", GEMINI_PIN), tester: role("agy", "sonnet") }, false],
    ["opencode with unknown coder family", { coder: role("opencode"), tester: role("opencode", CLAUDE_PIN) }, false],
    ["no declared model still refuses same CLI", { coder: role("claude"), tester: role("claude") }, false],
  ])("refuses %s outside single-agent mode", (_label, roles, dead) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    expect(resolveTester({ roles })).toMatchObject({ provider: null, refused: expect.stringMatching(/coder/) });
    expect(resolveTester({ panel: { single_agent: true }, roles })).toMatchObject({ provider: roles.tester.provider });
  });
});

describe("kj test marks and warns by running model family (HU-6163)", () => {
  it.each([
    ["agy on claude-* with claude coder", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, CLAUDE_PIN, /claude/i, /coder/i],
    ["solomon fallback agy on claude-* with claude coder", { coder: role("claude"), solomon: role("agy", CLAUDE_PIN) }, CLAUDE_PIN, /claude/i, /coder/i],
    ["claude tester with agy coder on claude-*", { coder: role("agy", CLAUDE_PIN), tester: role("claude") }, CLAUDE_DEFAULT_MODEL, /claude/i, /coder/i],
  ])("runs, warns and marks same_ai for %s", async (_label, roles, expectedModel, familyRx, coderRx) => {
    const { res, calls, saved, warn } = await runKjTest(roles);
    expect(res.ok).toBe(true);
    expect(calls).toEqual([[res.ranBy, expectedModel]]);
    expect(res.same_ai).toMatch(familyRx);
    expect(res.same_ai).toMatch(coderRx);
    expect(saved.same_ai).toMatch(familyRx);
    expect(saved.same_ai).toMatch(coderRx);
    expect(warn).toMatch(familyRx);
    expect(warn).toMatch(coderRx);
  });

  it.each([
    ["two known different families on agy", { coder: role("agy", GEMINI_PIN), tester: role("agy", CLAUDE_PIN) }, false, [["agy", CLAUDE_PIN]]],
    ["dead claude-* pin on agy falls back to gemini default", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, true, [["agy", null]]],
    ["incompatible alias on agy falls back to gemini default", { coder: role("claude"), tester: role("agy", "sonnet") }, false, [["agy", null]]],
    ["no declared model keeps unmarked cross-CLI run", { coder: role("claude"), solomon: role("agy") }, false, [["agy", null]]],
  ])("runs unmarked without warning for %s", async (_label, roles, dead, expectedCalls) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const { res, calls, saved, warn } = await runKjTest(roles);
    expect(res.ok).toBe(true);
    expect(calls).toEqual(expectedCalls);
    expect(res).not.toHaveProperty("same_ai");
    expect(saved).not.toHaveProperty("same_ai");
    expect(warn).toBe("");
  });

  it("refuses unknown-family same CLI before calling any agent and keeps legacy single-agent text", async () => {
    const refused = await runKjTest({ coder: role("agy", GEMINI_PIN), tester: role("agy", "nebula-9") });
    expect(refused.res.ok).toBe(false);
    expect(refused.calls).toEqual([]);
    const single = await runKjTest({ coder: role("claude"), tester: role("claude") }, { panel: { single_agent: true } });
    expect(single.res.same_ai).toBe("claude is also the coder");
    expect(single.saved.same_ai).toBe("claude is also the coder");
    expect(single.warn).toContain("Single-agent panel: the tester claude is also the coder; the contract is marked as the same AI.");
  });
});

describe("kj test --retry judges against recorded coder runs (HU-6163)", () => {
  it.each([
    ["no record falls back to declared coder", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, [], /claude/i],
    ["recorded codex run clears mark against declared claude coder", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, [{ provider: "codex", model: "gpt-5.4" }], null],
    ["recorded agy+claude-* marks claude tester even with codex declared coder", { coder: role("codex"), tester: role("claude") }, [{ provider: "agy", model: CLAUDE_PIN }], /claude/i],
    ["recorded agy+gemini clears agy+claude-* tester", { coder: role("claude"), tester: role("agy", CLAUDE_PIN) }, [{ provider: "agy", model: GEMINI_PIN }], null],
    ["recorded agy+gemini marks agy+gemini tester", { coder: role("claude"), tester: role("agy", "gemini-2.5-pro") }, [{ provider: "agy", model: GEMINI_PIN }], /gemini/i],
  ])("%s", async (_label, roles, coderRuns, markRx) => {
    const { res, saved, warn } = await runKjTest(roles, { retry: true, coderRuns });
    expect(res.ok).toBe(true);
    if (markRx) {
      expect(res.same_ai).toMatch(markRx);
      expect(saved.same_ai).toMatch(markRx);
      expect(warn).toMatch(markRx);
    } else {
      expect(res).not.toHaveProperty("same_ai");
      expect(saved).not.toHaveProperty("same_ai");
      expect(warn).toBe("");
    }
  });

  it("still marks claude tester when a recorded agy+claude-* coder run was retired since", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const { res, saved, warn } = await runKjTest(
      { coder: role("codex"), tester: role("claude") },
      { retry: true, coderRuns: [{ provider: "agy", model: CLAUDE_PIN }] },
    );
    expect(res.ok).toBe(true);
    expect(res.same_ai).toMatch(/claude/i);
    expect(saved.same_ai).toMatch(/claude/i);
    expect(warn).toMatch(/claude/i);
  });
});

describe("kj test tester backups by running model family (HU-6163)", () => {
  it.each([
    ["never runs declared tester model on backup", { coder: role("claude"), tester: { ...role("codex", "gpt-5.4"), fallback: role("agy") } }, false, [["codex", "gpt-5.4"], ["agy", null]], "agy", null],
    ["prefers independent codex over agy on alive claude-*", { coder: role("claude"), tester: { ...role("opencode"), fallback: { ...role("agy", CLAUDE_PIN), fallback: role("codex", "gpt-5.4") } } }, false, [["opencode", null], ["codex", "gpt-5.4"]], "codex", null],
    ["dead claude-* makes agy independent ahead of codex", { coder: role("claude"), tester: { ...role("opencode"), fallback: { ...role("agy", CLAUDE_PIN), fallback: role("codex", "gpt-5.4") } } }, true, [["opencode", null], ["agy", null]], "agy", null],
    ["marks agy backup on alive claude-* when coder is claude", { coder: role("claude"), tester: { ...role("opencode"), fallback: role("agy", CLAUDE_PIN) } }, false, [["opencode", null], ["agy", CLAUDE_PIN]], "agy", /claude/i],
    ["orders independent backup ahead of same-CLI same-family backup", { coder: role("agy", GEMINI_PIN), tester: { ...role("agy", CLAUDE_PIN), fallback: { ...role("agy", "gemini-2.5-pro"), fallback: role("codex") } } }, false, [["agy", CLAUDE_PIN], ["codex", null]], "codex", null],
    ["no declared model keeps legacy coder-backup text", { coder: role("claude"), tester: { ...role("agy"), fallback: role("claude") } }, false, [["agy", null], ["claude", CLAUDE_DEFAULT_MODEL]], "claude", /^claude is also the coder$/],
  ])("%s", async (_label, roles, dead, expectedCalls, expectedRunner, markRx) => {
    if (dead) recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const primary = roles.tester.provider;
    const { res, calls, saved, warn } = await runKjTest(roles, { answers: (who) => (who === primary ? { ok: false, exitCode: 1, error: QUOTA } : { ok: true, output: "done", exitCode: 0 }) });
    expect(res.ok).toBe(true);
    expect(res.ranBy).toBe(expectedRunner);
    expect(calls).toEqual(expectedCalls);
    if (markRx) {
      expect(res.same_ai).toMatch(markRx);
      expect(saved.same_ai).toMatch(markRx);
      expect(warn).toMatch(/same AI/i);
    } else {
      expect(res).not.toHaveProperty("same_ai");
      expect(saved).not.toHaveProperty("same_ai");
    }
  });
});

describe("kj init panel backup bias by model family (HU-6163)", () => {
  it.each([
    ["coder claude leaves default-gemini agy independent for reviewer", { coder: role("claude"), reviewer: role("codex"), tester: role("codex") }, "claude", ["claude", "codex", "agy"], "reviewer", "agy", false],
    ["coder claude leaves default-gemini agy independent for tester", { coder: role("claude"), reviewer: role("codex"), tester: role("opencode") }, "claude", ["claude", "agy", "opencode"], "tester", "agy", false],
    ["coder agy on claude-* leaves default-gemini agy independent over claude for tester", { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("codex") }, "opencode", ["claude", "codex", "agy"], "tester", "agy", false],
    ["coder agy on claude-* proposes independent gemini over claude for reviewer", { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("codex") }, "agy", ["claude", "codex", "agy", "gemini"], "reviewer", "gemini", false],
    ["coder agy on claude-* proposes independent codex over claude for tester", { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("agy", GEMINI_PIN) }, "agy", ["claude", "agy", "codex"], "tester", "codex", false],
    ["coder agy on claude-* falls back to marked claude for reviewer when none independent", { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("codex") }, "agy", ["codex", "claude", "agy"], "reviewer", "claude", true],
    ["coder agy on claude-* falls back to marked claude for tester when none independent", { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("codex") }, "agy", ["codex", "claude"], "tester", "claude", true],
  ])("%s", async (_label, rolesCfg, host, names, roleKey, expectedBackup, expectBiased) => {
    const avail = agents(...names);
    const roles = await panelRoles({ roles: rolesCfg }, avail, host);
    const target = roles.find((r) => r.key === roleKey);
    const options = backupOptions(target, avail);
    const line = panelLines([target], avail)[0];
    const log = createNoopLoggerWithContext();
    const outCfg = { roles: {} };
    setBackup(outCfg, target, expectedBackup, 12, log);
    expect(proposeBackup(target, avail)).toBe(expectedBackup);
    expect(options[0].value).toBe(expectedBackup);
    if (expectBiased) {
      expect(target.bias.get(expectedBackup)).toMatch(/claude|coder/i);
      expect(options.find((o) => o.value === expectedBackup).label).toMatch(/same AI/i);
      expect(line).toMatch(/same AI/i);
      expect(logsOf(log, "warn")).toMatch(/same AI/i);
    } else {
      expect(target.bias.has(expectedBackup)).toBe(false);
      expect(target.bias.has("claude")).toBe(true);
      expect(options.at(-1).label).toMatch(/same AI/i);
      expect(line).toBe(`  ${roleKey}: ${target.primary} → ${expectedBackup}`);
      expect(log.warn).not.toHaveBeenCalled();
    }
  });

  it("treats a dead claude-* pin on coder as agy default (gemini) and preserves no-model panel lines", async () => {
    recordDeadModel({ provider: "agy", model: CLAUDE_PIN, reason: "is not supported" });
    const rolesDead = await panelRoles({ roles: { coder: role("agy", CLAUDE_PIN), reviewer: role("codex"), tester: role("codex") } }, agents("claude", "codex", "agy"), "agy");
    expect(rolesDead.find((r) => r.key === "reviewer").bias.has("claude")).toBe(false);
    expect(rolesDead.find((r) => r.key === "tester").bias.has("claude")).toBe(false);
    const avail = agents("claude", "codex", "agy");
    const legacyRoles = await panelRoles({ roles: { coder: role("claude"), reviewer: role("codex") } }, avail, "claude");
    expect(panelLines(legacyRoles, avail)).toEqual([
      "  coder: claude → codex",
      "  reviewer: codex → agy",
      "  planner: claude → codex",
      "  tester: agy → codex",
      "  solomon: agy → claude (same AI as the host)",
    ]);
  });
});
