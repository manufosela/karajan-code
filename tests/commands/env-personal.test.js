// HU-5202: in personal mode kj env install and kj go change no team file and commit nothing.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/environment/board-access.js", async (orig) => ({ ...(await orig()), verifyBoardAccess: () => ({ ok: true, backend: "hu-board" }) }));
vi.mock("../../src/privacy/onboarding.js", () => ({ ensurePrivacyList: vi.fn() }));
// The real reads and writes, without `claude mcp add` nor the machine's qmd.
vi.mock("node:child_process", async (orig) => {
  const real = await orig();
  return { ...real, spawnSync: (bin, ...rest) => (["claude", "qmd"].includes(bin) ? { status: 0, stdout: "", stderr: "" } : real.spawnSync(bin, ...rest)) };
});

import { bootstrapCommand } from "../../src/commands/bootstrap.js";
import { envInstallCommand } from "../../src/commands/env.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { PERSONAL_ENV_NOTICE } from "../../src/harden/personal-mode.js";

const TEAM = { "AGENTS.md": "# team\n", "CLAUDE.md": "Team rule.\n", "GEMINI.md": "Other rule.\n", ".gitignore": ".karajan/\n", ".mcp.json": '{"mcpServers":{"kj-rag":{"command":"kj-rag-mcp"}}}' };
let repo;
let log;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
const untouched = () => {
  for (const [file, body] of Object.entries(TEAM)) expect(readFileSync(join(repo, file), "utf8")).toBe(body);
  expect(git("status", "--porcelain")).toBe("");
  expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");
};

beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  repo = mkdtempSync(join(tmpdir(), "kj-env-personal-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  for (const [file, body] of Object.entries(TEAM)) writeFileSync(join(repo, file), body);
  git("add", "-A");
  git("commit", "-q", "--no-verify", "-m", "chore: team");
  git("checkout", "-q", "-b", "feat/mine");
  mkdirSync(join(repo, ".karajan"));
  writeFileSync(join(repo, ".karajan", "kj.config.yml"), "harden:\n  personal: true\nstate_backend: hu-board\n");
});
afterEach(() => { vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });

describe("personal mode (HU-5202)", () => {
  it("kj env install leaves the team's files as they were, commits nothing and says so once", async () => {
    expect(await envInstallCommand({ config: { projectDir: repo }, flags: { rag: false, enforce: false } })).toEqual({ files: [], target: "all", migrated: [] });
    untouched();
    expect(log.mock.calls.flat().filter((l) => String(l).includes("personal mode"))).toEqual([PERSONAL_ENV_NOTICE]);
  });

  it("the review gate it installs leaves the team's .gitignore", async () => {
    await reviewGateCommand({ config: { projectDir: repo }, flags: { installGate: true } });
    process.exitCode = undefined; // no pre-commit hook in this repo
    expect(existsSync(join(repo, ".karajan", "review-gate"))).toBe(true);
    untouched();
  });

  it("kj go (bootstrap) finishes and commits no contract, even with a contract file changed meanwhile", async () => {
    const env = async () => { writeFileSync(join(repo, "GEMINI.md"), "changed\n"); return {}; };
    const deps = { env, start: async () => ({ status: "ok" }) };
    const res = await bootstrapCommand({ config: { projectDir: repo }, logger: { info: vi.fn(), error: vi.fn() }, deps });
    expect(res).toMatchObject({ ok: true, steps: expect.arrayContaining([{ name: "contract", status: "already" }]) });
    expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");
  });
});
