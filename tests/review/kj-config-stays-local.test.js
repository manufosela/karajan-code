// HU-5556 (ADR 0032 / ADR 0077): .karajan/kj.config.yml is per installation and
// stays ignored by git. kj init and kj harden stop re-including it and remove the
// re-include written by an earlier kj while leaving every other line untouched.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/harden/sandbox.js", () => ({ installSandbox: vi.fn(() => ({ state: "on" })), probeSandbox: () => ({ ok: true }) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn(async () => {}) }));
vi.mock("../../packages/ai-trash/src/install.js", () => ({ migrateGlobalHook: vi.fn(async () => ({ mutated: false, path: "" })) }));

import { hardenCommand } from "../../src/commands/harden.js";
import { initCommand } from "../../src/commands/init.js";
import { CONTRACT_BLOCK, ensureGateTrackable } from "../../src/review/gate-gitignore.js";

const dirs = [];
const tempDir = (prefix) => { const d = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(d); return d; };
const makeRepo = (gitignore) => {
  const dir = tempDir("kj-hu5556-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  writeFileSync(path.join(dir, ".gitignore"), gitignore, "utf8");
  return dir;
};
const isIgnored = (cwd, relPath) => {
  try { execFileSync("git", ["check-ignore", "-q", relPath], { cwd }); return true; } catch { return false; }
};
const readGitignore = (dir) => readFileSync(path.join(dir, ".gitignore"), "utf8");

const UP_TO_DATE_BLOCK = CONTRACT_BLOCK.filter((l) => l !== "!.karajan/kj.config.yml");
const LEGACY_BLOCK = UP_TO_DATE_BLOCK.toSpliced(UP_TO_DATE_BLOCK.indexOf("!.karajan/review-rules.md") + 1, 0, "!.karajan/kj.config.yml");
const buildGitignore = (block) => [
  "# MARKER_HU5556_HEAD", "node_modules/", "",
  "# Karajan environment (verdicts stay local; the contract is tracked)",
  ...block,
  "!.karajan/commands/", ".kj/", ".agent/", ".scannerwork/", ".reviews/",
  "# MARKER_HU5556_TAIL", "dist/", "",
].join("\n");

const runInit = async (dir) => {
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  await initCommand({
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    flags: { noInteractive: true, ollama: false, sonar: false, harden: false, rtk: false, squeezr: false, qmd: false, rulesync: false },
  });
};
const runHarden = async (dir) => {
  await hardenCommand({ projectDir: dir, profile: "standard", ci: false, guidelines: false, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
};
const COMMANDS = [["kj init", runInit], ["kj harden", runHarden]];

beforeEach(() => {
  const home = tempDir("kj-hu5556-home-");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nreviewer: codex\n", "utf8");
  vi.stubEnv("KARAJAN_HOME", home);
  vi.stubEnv("ATRIL_USER_ROOT", path.join(home, "no-user-store"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe("HU-5556: kj.config.yml stays local to each installation", () => {
  it("CONTRACT_BLOCK does not re-include .karajan/kj.config.yml", () => {
    expect(CONTRACT_BLOCK).not.toContain("!.karajan/kj.config.yml");
    expect(CONTRACT_BLOCK).toContain(".karajan/*");
  });

  it.each(COMMANDS)("%s writes a .gitignore contract block without !.karajan/kj.config.yml so git ignores it", async (_, run) => {
    const dir = makeRepo("node_modules/\n");
    await run(dir);
    const text = readGitignore(dir);
    expect(text).toContain(".karajan/*");
    expect(text).not.toContain("!.karajan/kj.config.yml");
    expect(isIgnored(dir, ".karajan/kj.config.yml")).toBe(true);
    expect(isIgnored(dir, ".karajan/review-gate")).toBe(false);
    expect(isIgnored(dir, ".karajan/coder-rules.md")).toBe(false);
  });

  it.each(COMMANDS)("%s removes !.karajan/kj.config.yml written by an earlier kj and leaves every other line unchanged", async (_, run) => {
    const before = buildGitignore(LEGACY_BLOCK);
    const dir = makeRepo(before);
    await run(dir);
    expect(readGitignore(dir)).toBe(before.replace("!.karajan/kj.config.yml\n", ""));
    expect(isIgnored(dir, ".karajan/kj.config.yml")).toBe(true);
  });

  it.each(COMMANDS)("%s leaves an already up-to-date .gitignore byte-identical", async (_, run) => {
    const expected = buildGitignore(UP_TO_DATE_BLOCK);
    const dir = makeRepo(expected);
    await run(dir);
    expect(readGitignore(dir)).toBe(expected);
  });

  it("ensureGateTrackable removes !.karajan/kj.config.yml and is a no-op once up to date", async () => {
    const before = buildGitignore(LEGACY_BLOCK);
    const expected = before.replace("!.karajan/kj.config.yml\n", "");
    const dir = makeRepo(before);
    const first = await ensureGateTrackable(dir);
    expect(first.changed).toBe(true);
    expect(readGitignore(dir)).toBe(expected);
    expect(isIgnored(dir, ".karajan/kj.config.yml")).toBe(true);
    const second = await ensureGateTrackable(dir);
    expect(second.changed).toBe(false);
    expect(readGitignore(dir)).toBe(expected);
  });

  it("ADR 0032 records that kj.config.yml is per installation and no longer travels with the repo", () => {
    const adr = readFileSync(new URL("../../.karajan/adrs/0032-team-state-what-is-common-travels-with-the-project-what-is-p.md", import.meta.url), "utf8");
    expect(adr).toMatch(/kj\.config\.yml.*per installation/i);
    expect(adr).toMatch(/leaves the shared state|stays ignored by git/i);
  });
});
