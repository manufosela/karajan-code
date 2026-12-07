import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hardenCommand, resolveCmds, resolveHookCmds } from "../../src/commands/harden.js";
import { detectStackRoots } from "../../src/harden/stack-roots.js";
import { installSandbox } from "../../src/harden/sandbox.js";
import { SANDBOX_OFF } from "../../src/checks/sandbox-state.js";
import { approveTrust } from "../../src/trust/store.js";

vi.mock("../../src/harden/sandbox.js", () => ({ installSandbox: vi.fn(() => ({ state: "on" })), probeSandbox: () => ({ ok: true }) }));

let repo;
const logger = { info: vi.fn(), error: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  repo = mkdtempSync(join(tmpdir(), "kj-harden-cmd-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("the hook commands of each stack root (HU-4036)", () => {
  const touch = (rel, content = "") => {
    mkdirSync(join(repo, rel, ".."), { recursive: true });
    writeFileSync(join(repo, rel), content);
  };
  it("a lone root at the top keeps today's flat commands, scoped or not", async () => {
    touch("pyproject.toml");
    expect(await resolveHookCmds(repo, detectStackRoots(repo))).toEqual(await resolveCmds(repo, "python"));
    touch("backend/go.mod");
    expect(await resolveHookCmds(repo, detectStackRoots(repo, { exclude: ["backend"] }))).toEqual(await resolveCmds(repo, "python"));
  });

  it("--only a nested root writes hooks that run its steps from that dir", async () => {
    for (const rel of ["pyproject.toml", "backend/go.mod"]) touch(rel);
    await hardenCommand({ projectDir: repo, only: ["backend"], config: false, ci: false, guidelines: false, json: true, logger });
    const hook = (name) => readFileSync(join(repo, ".karajan", "hooks", name), "utf8");
    expect(hook("pre-commit")).toContain("if kj_staged_touches ':(literal)backend'; then\n  (\n    cd 'backend'");
    expect(hook("pre-push")).toContain("    cd 'backend'\n    if ! command -v go >/dev/null 2>&1; then echo 'kj harden: tests skipped: go not found'; else go test ./...; fi || { echo 'kj harden: tests failed in backend'; exit 1; }");
  });

  it("two roots resolve each one from its own dir; a pinned step stays repo-wide", async () => {
    for (const rel of ["pyproject.toml", "svc/go.mod", "android/build.gradle"]) touch(rel);
    touch(".karajan/kj.config.yml", "harden:\n  commands:\n    lint: my-lint\n");
    await approveTrust({ projectDir: repo, projectConfig: { harden: { commands: { lint: "my-lint" } } } });
    expect(await resolveHookCmds(repo, detectStackRoots(repo))).toEqual({
      lint: "my-lint",
      roots: [
        { dir: ".", language: "python", format: "ruff format --check .", test: "pytest" },
        { dir: "android", language: "gradle", test: "gradle test" },
        { dir: "svc", language: "go", format: 'test -z "$(gofmt -l .)"', test: "go test ./..." },
      ],
    });
  });
});

describe("resolveCmds", () => {
  it("derives commands from package.json scripts", async () => {
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ scripts: { lint: "eslint .", "format:check": "prettier -c .", test: "vitest run" } })
    );
    expect(await resolveCmds(repo)).toEqual({
      lint: "npm run -s lint",
      format: "npm run -s format:check",
      test: "npm test",
    });
  });

  // KJC-BUG-0450 (#2789): the hooks used npm in a pnpm workspace while the CI used pnpm.
  it.each([
    ["pnpm-lock.yaml", null, { lint: "pnpm run -s lint", format: "pnpm run -s format:check", test: "pnpm test" }],
    ["yarn.lock", null, { lint: "yarn run lint", format: "yarn run format:check", test: "yarn test" }],
    ["bun.lock", null, { lint: "bun run lint", format: "bun run format:check", test: "bun run test" }],
    [null, "pnpm@9.12.0", { lint: "pnpm run -s lint", format: "pnpm run -s format:check", test: "pnpm test" }],
  ])("hook commands follow the package manager (lockfile %s, packageManager %s)", async (lock, packageManager, expected) => {
    const scripts = { lint: "eslint .", "format:check": "prettier -c .", test: "vitest run" };
    writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts, ...(packageManager ? { packageManager } : {}) }));
    if (lock) writeFileSync(join(repo, lock), "");
    expect(await resolveCmds(repo)).toEqual(expected);
  });

  it("falls back to framework detection when no test script", async () => {
    writeFileSync(join(repo, "package.json"), JSON.stringify({ devDependencies: { vitest: "^4" } }));
    expect((await resolveCmds(repo)).test).toBe("npx vitest run");
  });

  // KJC-BUG-0411 (#2563): uv/poetry keep pytest and ruff in the venv, so a bare
  // command exits 127; the project's manager runs them.
  it.each([
    ["uv.lock", "uv run"],
    ["poetry.lock", "poetry run"],
  ])("runs python commands through the manager when %s exists (KJC-BUG-0411)", async (lock, runner) => {
    writeFileSync(join(repo, "pyproject.toml"), "[project]\nname = \"x\"\n");
    writeFileSync(join(repo, lock), "");
    expect(await resolveCmds(repo, "python")).toEqual({
      lint: `${runner} ruff check .`,
      format: `${runner} ruff format --check .`,
      test: `${runner} pytest`,
    });
  });

  it("keeps bare python commands without a uv or poetry lock (KJC-BUG-0411)", async () => {
    expect((await resolveCmds(repo, "python")).test).toBe("pytest");
  });
});

describe("hardenCommand", () => {
  // KJC-BUG-0289 (#1984): what kj harden generates, kj commits (KJC-BUG-0273's
  // path), never what was dirty before and never on the base branch. Left to the
  // agent, 3.2k generated lines exceeded its own PR size and stayed untracked.
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const withHistory = () => {
    git("config", "user.email", "t@t");
    git("config", "user.name", "T");
    writeFileSync(join(repo, "README.md"), "hi\n");
    git("add", "README.md");
    git("commit", "-qm", "chore: first");
    git("branch", "-M", "main"); // CI's init.defaultBranch may differ; the base branch kj resolves is main
  };

  it("commits the contract it generated on a branch, leaving what was dirty before (KJC-BUG-0289)", async () => {
    withHistory();
    git("checkout", "-qb", "chore/kj");
    writeFileSync(join(repo, "CLAUDE.md"), "# mine, edited before kj ran\n");
    const res = await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    expect(res.ok).toBe(true);
    expect(res.contract.committed).toBe(true);
    expect(git("log", "-1", "--format=%s")).toMatch(/^chore\(kj\)/);
    const files = git("show", "--name-only", "--format=", "HEAD").trim().split("\n");
    expect(files).toContain(".editorconfig");
    expect(files).not.toContain("CLAUDE.md");
    expect(git("status", "--porcelain", "--", "CLAUDE.md").trim()).toBe("?? CLAUDE.md");
    // KJC-BUG-0608: with history the hooks are the seal's (kj harden --commit), never the contract's.
    expect(files).not.toContain(".karajan/hooks/pre-commit");
    expect(git("status", "--porcelain", "--", ".karajan/hooks").trim()).toMatch(/^\?\? \.karajan\/hooks\//);
  });

  it("on the base branch it commits nothing and says where the commit belongs", async () => {
    withHistory();
    // standard: minimal generates hooks alone, which with history are the seal's, not the contract's.
    const res = await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    expect(res.ok).toBe(true);
    expect(res.contract.committed).toBe(false);
    expect(res.contract.reason).toMatch(/base branch/);
    expect(git("log", "-1", "--format=%s")).toBe("chore: first\n");
  });

  it("installs hooks and reports ok", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "standard", logger });
    expect(res.ok).toBe(true);
    expect(res.hooks).toHaveLength(5);
    expect(existsSync(join(repo, ".karajan", "hooks", "commit-msg"))).toBe(true);
    expect(logger.info).toHaveBeenCalled();
  });

  it("dry-run writes nothing and emits JSON when asked", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "minimal", dryRun: true, json: true, logger });
    expect(res.ok).toBe(true);
    expect(existsSync(join(repo, ".karajan", "hooks", "commit-msg"))).toBe(false);
    const payload = JSON.parse(logger.info.mock.calls.at(-1)[0]);
    expect(payload).toMatchObject({ ok: true, profile: "minimal", dryRun: true });
  });

  const seedPythonWrapper = () => {
    mkdirSync(join(repo, "wrappers", "python"), { recursive: true });
    writeFileSync(join(repo, "wrappers", "python", "pyproject.toml"), "");
  };

  it("honours kj.harden.exclude from package.json (KJC-TSK-0564)", async () => {
    writeFileSync(join(repo, "package.json"), JSON.stringify({ kj: { harden: { exclude: ["wrappers"] } } }));
    seedPythonWrapper();
    const res = await hardenCommand({ projectDir: repo, profile: "standard", json: true, logger });
    expect(res.ok).toBe(true);
    expect(res.configs.some((c) => c.file.includes("wrappers"))).toBe(false);
  });

  it("--exclude flag skips a language root (KJC-TSK-0564)", async () => {
    writeFileSync(join(repo, "package.json"), "{}");
    seedPythonWrapper();
    const res = await hardenCommand({ projectDir: repo, exclude: ["wrappers"], json: true, logger });
    expect(res.configs.some((c) => c.file.includes("wrappers"))).toBe(false);
  });

  it("--report is read-only and emits the advisory (KJC-TSK-0566)", async () => {
    writeFileSync(join(repo, "package.json"), "{}");
    const res = await hardenCommand({ projectDir: repo, report: true, logger });
    expect(res).toMatchObject({ ok: true, report: true });
    expect(Array.isArray(res.artifacts)).toBe(true);
    expect(existsSync(join(repo, ".karajan", "hooks", "commit-msg"))).toBe(false);
    expect(logger.info.mock.calls.flat().join("\n")).toContain("advisory report");
  });

  it("--report --json emits the structured comparison", async () => {
    writeFileSync(join(repo, "package.json"), "{}");
    await hardenCommand({ projectDir: repo, report: true, json: true, logger });
    const payload = JSON.parse(logger.info.mock.calls.at(-1)[0]);
    expect(Array.isArray(payload.artifacts)).toBe(true);
  });

  it("--interactive without a TTY falls back to a normal install (KJC-TSK-0567)", async () => {
    // vitest has no TTY, so the interactive branch is skipped and seed-if-absent runs.
    const res = await hardenCommand({ projectDir: repo, interactive: true, logger });
    expect(res.ok).toBe(true);
    expect(existsSync(join(repo, ".karajan", "hooks", "commit-msg"))).toBe(true);
  });

  // KJC-TSK-1504: Gemini CLI reads GEMINI.md unless its settings name AGENTS.md.
  it("names AGENTS.md in .gemini/settings.json with the guidelines", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "standard", ci: false, logger });
    expect(res.guidelines).toContainEqual({ file: ".gemini/settings.json", action: "inserted" });
    expect(JSON.parse(readFileSync(join(repo, ".gemini", "settings.json"), "utf8")).context.fileName).toEqual(["AGENTS.md"]);
  });

  // HU-4393: a repo hardened by an older kj keeps its old .karajan block; harden completes it.
  it("completes the .karajan block of a .gitignore written by an older kj (HU-4393)", async () => {
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n.karajan/\n");
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    const ignore = readFileSync(join(repo, ".gitignore"), "utf8");
    expect(ignore).toContain("!.karajan/coder-rules.md");
    expect(ignore).not.toContain("!.karajan/kj.config.yml");
    expect(ignore).not.toMatch(/^\.karajan\/$/m);
    expect(ignore).toContain("node_modules/");
  });

  it("does not rewrite a completed .karajan block on a second harden (HU-4393)", async () => {
    writeFileSync(join(repo, ".gitignore"), ".karajan/\n");
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    const first = readFileSync(join(repo, ".gitignore"), "utf8");
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(first);
  });

  // KJC-BUG-0609 (HU-4405): a repo never kj-init'ed got no .karajan block, and kj's own runtime
  // (.karajan/traces/) showed up untracked after the first commit.
  it("writes kj's .karajan block into a .gitignore that has none, and once (KJC-BUG-0609)", async () => {
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    const ignore = readFileSync(join(repo, ".gitignore"), "utf8");
    expect(ignore).toMatch(/^node_modules\/\n/);
    expect(ignore).toMatch(/^\.karajan\/\*$/m);
    expect(ignore).toContain("!.karajan/hooks/pre-commit");
    await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(ignore);
  });

  it("leaves the .gitignore alone on a dry run (HU-4393)", async () => {
    writeFileSync(join(repo, ".gitignore"), ".karajan/\n");
    await hardenCommand({ projectDir: repo, profile: "standard", dryRun: true, logger });
    expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(".karajan/\n");
  });

  // KJC-TSK-1241: inside the sandbox kj run cannot push, open the PR or reach
  // Sonar, and the Sentinel guards the harness without it. So it is opt-in.
  it("leaves the host sandbox alone unless asked (KJC-TSK-1241)", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, logger });
    expect(res.ok).toBe(true);
    expect(installSandbox).not.toHaveBeenCalled();
    expect(res.sandbox).toBeUndefined();
  });

  it("turns the host sandbox on with sandbox: true (kj harden --sandbox)", async () => {
    const res = await hardenCommand({ projectDir: repo, profile: "standard", ci: false, guidelines: false, sandbox: true, logger });
    expect(installSandbox).toHaveBeenCalledWith(expect.objectContaining({ projectDir: repo }));
    expect(res.sandbox).toBe("on");
  });

  // HU-5234: a script run by its path is not seen by the Sentinel; kj harden says it, once.
  const sandboxLines = async (opts = {}) => {
    const info = vi.fn();
    await hardenCommand({ projectDir: repo, ci: false, guidelines: false, logger: { ...logger, info }, ...opts });
    return info.mock.calls.flat().filter((l) => l.includes("host sandbox"));
  };

  it("says once what the Sentinel does not see while the sandbox is off, and how to turn it on", async () => {
    expect(await sandboxLines()).toEqual([`  • host sandbox ${SANDBOX_OFF} (kj harden --sandbox)`]);
  });

  it("asked for and still off: the same text, without sending back to --sandbox", async () => {
    expect(await sandboxLines({ sandbox: true })).toEqual([`  • host sandbox ${SANDBOX_OFF}`]);
  });

  it("says nothing with the sandbox on, in a dry run, in minimal, or when the Sentinel is not wired", async () => {
    expect(await sandboxLines({ dryRun: true })).toEqual([]);
    expect(await sandboxLines({ profile: "minimal" })).toEqual([]);
    const local = join(repo, ".claude", "settings.local.json");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(local, "{ not json");
    expect(await sandboxLines()).toEqual([]);
    writeFileSync(local, JSON.stringify({ sandbox: { enabled: true, allowUnsandboxedCommands: false } }));
    expect(await sandboxLines()).toEqual([]);
  });

  // KJC-BUG-0420 (#2664): consumer CI installs kj from npm; an unpublished pin killed policy-check.
  it("pins the policy workflow to a version npm has, and warns when it is not the running one", async () => {
    mkdirSync(join(repo, ".karajan"), { recursive: true });
    writeFileSync(join(repo, ".karajan", "policy.yml"), "rules: []\n");
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ versions: { "4.70.1": {} } }) }));
    const warn = vi.fn();
    await hardenCommand({ projectDir: repo, profile: "standard", guidelines: false, fetchFn, logger: { ...logger, warn } });
    expect(readFileSync(join(repo, ".github", "workflows", "kj-policy.yml"), "utf8")).toMatch(/@4\.70\.1\b/);
    expect(warn.mock.calls.flat().join("\n")).toMatch(/is not on npm yet; each workflow pins/);
  });

  // KJC-BUG-0611 (HU-4410): test-on-push was decided before the workflows were written, so the
  // second kj harden saw the new CI and rewrote the sealed pre-push hook with nothing changed.
  it("converges on the first run: pre-push already leaves the tests to the CI it installs", async () => {
    writeFileSync(join(repo, "package.json"), '{"name":"conv","version":"1.0.0","scripts":{"test":"vitest run"}}\n');
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => ({ versions: {} }) }));
    const info = vi.fn();
    await hardenCommand({ projectDir: repo, profile: "standard", guidelines: false, fetchFn, logger: { ...logger, info } });
    expect(info.mock.calls.flat().join("\n")).toMatch(/CI already runs the suite per PR/);
    const prePush = readFileSync(join(repo, ".karajan", "hooks", "pre-push"), "utf8");
    const again = await hardenCommand({ projectDir: repo, profile: "standard", guidelines: false, fetchFn, logger });
    expect(again.hooks.find((h) => h.hook === "pre-push").action).toBe("unchanged");
    expect(readFileSync(join(repo, ".karajan", "hooks", "pre-push"), "utf8")).toBe(prePush);
  });

  it("returns ok:false on a non-repo dir without throwing", async () => {
    const plain = mkdtempSync(join(tmpdir(), "kj-plain-"));
    const res = await hardenCommand({ projectDir: plain, logger });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Not a git repository/);
    rmSync(plain, { recursive: true, force: true });
  });
});
