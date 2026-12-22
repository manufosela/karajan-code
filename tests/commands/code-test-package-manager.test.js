// HU-5983: kj test and kj code tell the agent which package manager the project uses,
// and detect when an agent ran another package manager and left dependencies changed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/prompts/card-context.js", () => ({ resolveCardContext: vi.fn(async () => null) }));
vi.mock("../../src/hu/take-card.js", () => ({ takeCard: vi.fn() }));
vi.mock("../../src/skills/role-skills.js", () => ({
  roleSkills: vi.fn(async () => ({ skills: [], dropped: [], limit: 3, source: "legacy" })),
  buildRoleSkillSection: vi.fn(() => ""),
}));

const { createAgent } = await import("../../src/agents/index.js");
const { codeCommand } = await import("../../src/commands/code.js");
const { testAuthorCommand } = await import("../../src/commands/test-author.js");
const { HOOK_RUNNERS } = await import("../../src/commands/harden.js");
const { packageManagerGuard } = await import("../../src/commands/package-manager-guard.js");
const { declaredPackageManager, detectPackageManager } = await import("../../src/harden/workflow-engine.js");

const CARD_ID = "HU-7";
const CARD = {
  huId: CARD_ID,
  title: "Add slugify helper",
  section: `## Card ${CARD_ID}`,
  acceptanceTests: [{ type: "gherkin", content: "Given a string, Then slugify returns kebab-case" }],
};
const SAMPLE_TEST = 'import { expect, it } from "vitest";\nit("works", () => { expect(1).toBe(2); });\n';
const FORBIDS_OTHER_PM = /(?:do not|don't|never)\b[^\n.]*(?:\b(?:install|reinstall|change|modify|add|update)\b[^\n.]*\bdependenc[^\n.]*\b(?:other|another|different|npm|pnpm|yarn|bun)\b|\b(?:other|another|different|npm|pnpm|yarn|bun)\b[^\n.]*\b(?:install|reinstall|change|modify|add|update)\b[^\n.]*\bdependenc)/i;
const DEPS_CHANGED = /(?:dependenc(?:y|ies)|node_modules)[\s\S]*\b(?:chang|modif|alter|reinstall|overwrit|overwrote|replac|corrupt|touch)|(?:chang|modif|alter|reinstall|overwrit|overwrote|replac|corrupt|touch)\w*[\s\S]*(?:dependenc(?:y|ies)|node_modules)/i;

let repo, exitBefore, logger;

const put = (rel, body) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), body);
};
const remove = (rel) => rmSync(join(repo, rel), { recursive: true, force: true });
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
  cwd: repo, encoding: "utf8", env: isolatedGitEnv(),
});
const commitAll = () => { git("add", "-A"); git("commit", "-q", "-m", "setup"); };
const cleanTree = () => { git("reset", "-q", "--hard", "HEAD"); git("clean", "-qfd"); };
const contractPath = () => join(repo, ".karajan", "harness", "test-contract", `${CARD_ID}.json`);
const config = () => ({
  projectDir: repo,
  coder: "claude",
  development: { methodology: "tdd" },
  link: { session_count: false },
  roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } },
});
const logText = (spy) => spy.mock.calls.flat().join("\n");

const runKjTest = async (act = () => put("tests/feature.test.js", SAMPLE_TEST)) => {
  let prompt = "";
  const agent = {
    runTask: vi.fn(async (args) => {
      prompt = args.prompt;
      act();
      return { ok: true, output: "done", exitCode: 0, provider: "agy" };
    }),
  };
  const deps = {
    resolveCardContext: vi.fn(async () => CARD),
    assertAgentsAvailable: vi.fn(),
    createAgent: vi.fn(() => agent),
    resolveRagContext: vi.fn(async () => null),
    pinnedCommands: vi.fn(async () => ({})),
    runTestFiles: vi.fn(),
    takeCard: vi.fn(),
  };
  const result = await testAuthorCommand({ config: config(), logger, flags: { card: CARD_ID, brief: true }, deps });
  return { result, prompt, exitCode: process.exitCode };
};

const runKjCode = async (act = () => put("src/sum.js", 'export const marker = "MARKER_OK_HU5983";\n')) => {
  let prompt = "";
  createAgent.mockReturnValue({
    runTask: vi.fn(async (args) => {
      prompt = args.prompt;
      act();
      return { ok: true, output: "done", exitCode: 0, provider: "claude" };
    }),
  });
  const result = await codeCommand({ task: "add slugify helper", config: config(), logger, flags: { brief: true } });
  return { result, prompt, exitCode: process.exitCode };
};

const resetLogsAndExit = () => {
  process.exitCode = undefined;
  logger.info.mockClear();
  logger.warn.mockClear();
  logger.error.mockClear();
};

beforeEach(() => {
  vi.clearAllMocks();
  exitBefore = process.exitCode;
  process.exitCode = undefined;
  logger = { ...createNoopLoggerWithContext(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  repo = mkdtempSync(join(tmpdir(), "kj-pm-guard-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("src/sum.js", "export const sum = (a, b) => a + b;\n");
  commitAll();
});

afterEach(() => {
  process.exitCode = exitBefore;
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

describe("kj test and kj code package manager prompt and guard (HU-5983)", () => {
  describe("prompt names the project package manager, test command, and forbids changing deps with another", () => {
    it.each([
      ["pnpm", "pnpm-lock.yaml", "lockfileVersion: '9.0'\n", /\bpnpm (?:run )?test\b/],
      ["yarn", "yarn.lock", "# yarn lockfile v1\n", /\byarn (?:run )?test\b/],
      ["npm", "package-lock.json", '{"lockfileVersion":3}\n', /\bnpm (?:run )?test\b/],
      ["bun", "bun.lock", "{}\n", /\bbun (?:run )?test\b/],
      ["bun", "bun.lockb", "MARKER_BUN_LOCKB_HU5983\n", /\bbun (?:run )?test\b/],
    ])("tells kj test and kj code about %s from %s", async (pm, lockfile, lockBody, testCmd) => {
      put("package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }));
      put(lockfile, lockBody);
      commitAll();

      const { prompt: testPrompt } = await runKjTest();
      cleanTree();
      resetLogsAndExit();
      const { prompt: codePrompt } = await runKjCode();

      const pmRe = new RegExp(`\\b${pm}\\b`);
      expect(testPrompt).toMatch(/package manager/i);
      expect(testPrompt).toMatch(pmRe);
      expect(testPrompt).toMatch(testCmd);
      expect(testPrompt).toMatch(FORBIDS_OTHER_PM);
      expect(codePrompt).toMatch(/package manager/i);
      expect(codePrompt).toMatch(pmRe);
      expect(codePrompt).toMatch(testCmd);
      expect(codePrompt).toMatch(FORBIDS_OTHER_PM);
    });

    it("tells kj test and kj code about package.json packageManager even with no lockfile", async () => {
      put("package.json", JSON.stringify({ name: "demo", packageManager: "pnpm@9.12.0", scripts: { test: "vitest run" } }));
      commitAll();

      const { prompt: testPrompt } = await runKjTest();
      cleanTree();
      resetLogsAndExit();
      const { prompt: codePrompt } = await runKjCode();

      expect(testPrompt).toMatch(/package manager/i);
      expect(testPrompt).toMatch(/\bpnpm\b/);
      expect(testPrompt).toMatch(/\bpnpm (?:run )?test\b/);
      expect(testPrompt).toMatch(FORBIDS_OTHER_PM);
      expect(codePrompt).toMatch(/package manager/i);
      expect(codePrompt).toMatch(/\bpnpm\b/);
      expect(codePrompt).toMatch(/\bpnpm (?:run )?test\b/);
      expect(codePrompt).toMatch(FORBIDS_OTHER_PM);
    });

    it("prefers package.json packageManager over a different lockfile in both kj test and kj code", async () => {
      put("package.json", JSON.stringify({ name: "demo", packageManager: "yarn@4.5.0", scripts: { test: "vitest run" } }));
      put("package-lock.json", '{"lockfileVersion":3}\n');
      commitAll();

      const { prompt: testPrompt } = await runKjTest();
      cleanTree();
      resetLogsAndExit();
      const { prompt: codePrompt } = await runKjCode();

      expect(testPrompt).toMatch(/package manager/i);
      expect(testPrompt).toMatch(/\byarn\b/);
      expect(testPrompt).toMatch(/\byarn (?:run )?test\b/);
      expect(testPrompt).toMatch(FORBIDS_OTHER_PM);
      expect(codePrompt).toMatch(/package manager/i);
      expect(codePrompt).toMatch(/\byarn\b/);
      expect(codePrompt).toMatch(/\byarn (?:run )?test\b/);
      expect(codePrompt).toMatch(FORBIDS_OTHER_PM);
    });
  });

  describe("prompt says nothing about a package manager when no lockfile and no packageManager field exist", () => {
    it.each([
      ["a package.json without packageManager and no lockfile", { "package.json": JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }) }],
      ["no package.json and no lockfile", {}],
    ])("omits package manager guidance from kj test and kj code with %s", async (_, files) => {
      Object.entries(files).forEach(([p, body]) => put(p, body));
      if (Object.keys(files).length) commitAll();

      const { prompt: testPrompt } = await runKjTest();
      cleanTree();
      resetLogsAndExit();
      const { prompt: codePrompt } = await runKjCode();

      expect(testPrompt).not.toMatch(/package manager/i);
      expect(testPrompt).not.toMatch(/\b(?:npm|pnpm|yarn|bun) (?:run )?test\b/i);
      expect(testPrompt).not.toMatch(FORBIDS_OTHER_PM);
      expect(codePrompt).not.toMatch(/package manager/i);
      expect(codePrompt).not.toMatch(/\b(?:npm|pnpm|yarn|bun) (?:run )?test\b/i);
      expect(codePrompt).not.toMatch(FORBIDS_OTHER_PM);
    });
  });

  describe("reports when an agent ran another package manager and left dependencies changed", () => {
    it("fails kj code naming the dependency change, the offending manager and the restore command", async () => {
      put("package.json", JSON.stringify({ name: "demo", packageManager: "pnpm@9.12.0", scripts: { test: "vitest run" } }));
      put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      commitAll();
      put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n");

      const { result, exitCode } = await runKjCode(() => {
        put("src/sum.js", 'export const marker = "MARKER_CODE_NPM_HU5983";\n');
        remove("node_modules/.modules.yaml");
        put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
        put("package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      });

      const errorText = logText(logger.error);
      expect(result.ok).toBe(false);
      expect(exitCode).toBe(1);
      expect(errorText).toMatch(DEPS_CHANGED);
      expect(errorText).toMatch(/\bnpm\b/i);
      expect(errorText).toMatch(/\bpnpm install\b/);
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("fails kj test without recording a contract when the tester runs another package manager", async () => {
      put("package.json", JSON.stringify({ name: "demo", packageManager: "pnpm@9.12.0", scripts: { test: "vitest run" } }));
      put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      commitAll();
      put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n");

      const { result, exitCode } = await runKjTest(() => {
        put("tests/feature.test.js", SAMPLE_TEST);
        remove("node_modules/.modules.yaml");
        put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
        put("package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      });

      const errorText = `${result.error ?? ""}\n${logText(logger.error)}`;
      expect(result.ok).toBe(false);
      expect(exitCode).toBe(1);
      expect(existsSync(contractPath())).toBe(false);
      expect(errorText).toMatch(DEPS_CHANGED);
      expect(errorText).toMatch(/\bnpm\b/i);
      expect(errorText).toMatch(/\bpnpm install\b/);
    });

    it("catches gitignored node_modules changes in both kj test and kj code even without a foreign lockfile", async () => {
      put("package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }));
      put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      commitAll();
      put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n");

      const testRun = await runKjTest(() => {
        put("tests/feature.test.js", SAMPLE_TEST);
        remove("node_modules/.modules.yaml");
        put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      });
      const testError = `${testRun.result.error ?? ""}\n${logText(logger.error)}`;
      const testContractExists = existsSync(contractPath());

      cleanTree();
      remove("node_modules");
      put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n");
      resetLogsAndExit();

      const codeRun = await runKjCode(() => {
        put("src/sum.js", 'export const marker = "MARKER_NM_ONLY_HU5983";\n');
        remove("node_modules/.modules.yaml");
        put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      });
      const codeError = logText(logger.error);

      expect(testRun.result.ok).toBe(false);
      expect(testRun.exitCode).toBe(1);
      expect(testContractExists).toBe(false);
      expect(testError).toMatch(DEPS_CHANGED);
      expect(testError).toMatch(/\bnpm\b/i);
      expect(testError).toMatch(/\bpnpm install\b/);
      expect(codeRun.result.ok).toBe(false);
      expect(codeRun.exitCode).toBe(1);
      expect(codeError).toMatch(DEPS_CHANGED);
      expect(codeError).toMatch(/\bnpm\b/i);
      expect(codeError).toMatch(/\bpnpm install\b/);
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it.each([
      ["pnpm", "npm", "package-lock.json", "node_modules/.package-lock.json", "pnpm-lock.yaml", "node_modules/.modules.yaml", /\bnpm (?:ci|install)\b/],
      ["yarn", "npm", "package-lock.json", "node_modules/.package-lock.json", "yarn.lock", "node_modules/.yarn-integrity", /\bnpm (?:ci|install)\b/],
      ["bun", "npm", "package-lock.json", "node_modules/.package-lock.json", "bun.lock", "node_modules/.bun/pkg@1.0.0/package.json", /\bnpm (?:ci|install)\b/],
      ["npm", "yarn", "yarn.lock", "node_modules/.yarn-integrity", "package-lock.json", "node_modules/.package-lock.json", /\byarn(?: install)?\b.*(?:--frozen-lockfile|--immutable)|\byarn install\b/],
      ["npm", "bun", "bun.lock", "node_modules/.bun/pkg@1.0.0/package.json", "package-lock.json", "node_modules/.package-lock.json", /\bbun install\b/],
    ])("reports %s and the %s restore command when %s is overwritten", async (offender, projectPm, projectLock, projectMarker, foreignLock, foreignMarker, restoreCmd) => {
      put("package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }));
      put(projectLock, "MARKER_LOCK_HU5983\n");
      commitAll();
      put(projectMarker, "MARKER_BEFORE_HU5983\n");

      const topMarker = projectMarker.split("/").slice(0, 2).join("/");
      const { result, exitCode } = await runKjCode(() => {
        put("src/sum.js", 'export const marker = "MARKER_PAIR_HU5983";\n');
        remove(topMarker);
        put(foreignLock, "MARKER_FOREIGN_LOCK_HU5983\n");
        put(foreignMarker, "MARKER_FOREIGN_NM_HU5983\n");
      });

      const errorText = logText(logger.error);
      expect(result.ok).toBe(false);
      expect(exitCode).toBe(1);
      expect(errorText).toMatch(DEPS_CHANGED);
      expect(errorText).toMatch(new RegExp(`\\b${offender}\\b`, "i"));
      expect(errorText).toMatch(restoreCmd);
      expect(logText(logger.info)).not.toContain("The work is in the tree");
    });

    it("detects a foreign package manager even when node_modules did not exist before the run", async () => {
      put("package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }));
      put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      commitAll();

      const { result, exitCode } = await runKjCode(() => {
        put("src/sum.js", 'export const marker = "MARKER_FRESH_HU5983";\n');
        put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
        put("package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      });

      const errorText = logText(logger.error);
      expect(result.ok).toBe(false);
      expect(exitCode).toBe(1);
      expect(errorText).toMatch(DEPS_CHANGED);
      expect(errorText).toMatch(/\bnpm\b/i);
      expect(errorText).toMatch(/\bpnpm install\b/);
    });

    it("succeeds when neither kj test nor kj code changes dependencies, including with a pre-existing marker", async () => {
      put("package.json", JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }));
      put("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
      commitAll();
      put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n");

      const cleanTest = await runKjTest();
      cleanTree();
      resetLogsAndExit();
      const cleanCode = await runKjCode();

      cleanTree();
      remove("node_modules");
      put("node_modules/.package-lock.json", '{"lockfileVersion":3,"packages":{}}\n');
      resetLogsAndExit();
      const staleMarkerCode = await runKjCode();

      expect(cleanTest.result.ok).toBe(true);
      expect(cleanTest.exitCode).toBeUndefined();
      expect(cleanCode.result.ok).toBe(true);
      expect(cleanCode.exitCode).toBeUndefined();
      expect(staleMarkerCode.result.ok).toBe(true);
      expect(staleMarkerCode.exitCode).toBeUndefined();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  it("packageManagerGuard reports a violation on a throwing run that dirtied node_modules and rethrows when clean", async () => {
    put("package-lock.json", '{"lockfileVersion":3}\n');
    const dirty = await packageManagerGuard(repo).watch(async () => { put("node_modules/.modules.yaml", "packageManager: pnpm@9.12.0\n"); throw new Error("MARKER_AGENT_DOWN"); });
    remove("node_modules");
    await expect(packageManagerGuard(repo).watch(async () => { throw new Error("MARKER_AGENT_DOWN"); })).rejects.toThrow("MARKER_AGENT_DOWN");
    expect(dirty.violation).toMatch(/\bpnpm\b/);
    expect(dirty.violation).toContain("npm ci");
    expect(dirty.violation).toContain("MARKER_AGENT_DOWN");
  });

  it("declaredPackageManager reads npm-shrinkwrap.json and returns null with nothing while detectPackageManager defaults to npm", () => {
    expect(declaredPackageManager(repo)).toBeNull();
    expect(detectPackageManager(repo)).toBe("npm");
    put("npm-shrinkwrap.json", '{"lockfileVersion":3}\n');
    expect(declaredPackageManager(repo)).toBe("npm");
  });

  it("HOOK_RUNNERS maps npm, pnpm, yarn and bun test and script commands", () => {
    expect([HOOK_RUNNERS.npm.test, HOOK_RUNNERS.pnpm.test, HOOK_RUNNERS.yarn.test, HOOK_RUNNERS.bun.test]).toEqual(["npm test", "pnpm test", "yarn test", "bun run test"]);
    expect([HOOK_RUNNERS.npm.run("lint"), HOOK_RUNNERS.pnpm.run("lint"), HOOK_RUNNERS.yarn.run("lint"), HOOK_RUNNERS.bun.run("lint")]).toEqual(["npm run -s lint", "pnpm run -s lint", "yarn run lint", "bun run lint"]);
  });
});
