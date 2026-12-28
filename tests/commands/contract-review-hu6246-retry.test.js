import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../src/harden/contract-review.js", () => ({ reviewContractCommit: vi.fn() }));
vi.mock("../../src/environment/playbook.js", () => ({ installPlaybook: vi.fn(), renderPlaybook: vi.fn(() => "method") }));
vi.mock("../../src/environment/board-access.js", () => ({ verifyBoardAccess: () => ({ ok: true, backend: "hu-board" }) }));
vi.mock("../../src/environment/mcp-wiring.js", () => ({ installProjectMcp: vi.fn() }));
vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../src/commands/review-gate.js", () => ({ reviewGateCommand: vi.fn(async () => ({ installed: true, enforced: true })) }));
import { reviewContractCommit } from "../../src/harden/contract-review.js";
import { installPlaybook } from "../../src/environment/playbook.js";
import { envInstallCommand } from "../../src/commands/env.js";
import { bootstrapCommand } from "../../src/commands/bootstrap.js";
import { markEnvPending, projectPrepared, ENV_PENDING_FILE } from "../../src/environment/env-pending.js";

let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (file, content) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), content); };
const generated = () => write("AGENTS.md", "MARKER_CONTRACT_HU6246\n");
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  vi.mocked(reviewContractCommit).mockReset();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-contract-review-"));
  git("init", "-q", "-b", "main");
  git("config", "core.hooksPath", ".git/hooks"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.test");
  write(".karajan/review-gate", "enabled\n"); git("add", ".karajan/review-gate"); git("commit", "-qm", "chore: initial"); git("checkout", "-qb", "work");
  write(".git/hooks/pre-commit", "#!/bin/sh\ntest -f .git/MARKER_APPROVED\n");
  fs.chmodSync(path.join(dir, ".git/hooks/pre-commit"), 0o755);
  vi.mocked(installPlaybook).mockImplementation(async () => { generated(); return { files: ["AGENTS.md"] }; });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

it.each(["approved", "rejected"])("env install reviews its contract before a %s commit and clears pending", async (verdict) => {
  await markEnvPending(dir);
  const head = git("rev-parse", "HEAD");
  vi.mocked(reviewContractCommit).mockImplementation(async () => {
    if (verdict === "approved") write(".git/MARKER_APPROVED", "yes");
    return { status: verdict };
  });
  const result = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } });
  const output = vi.mocked(console.log).mock.calls.flat().join("\n");
  expect(reviewContractCommit).toHaveBeenCalledOnce();
  expect(result.exitCode).toBe(verdict === "approved" ? undefined : 3);
  expect(git("rev-parse", "HEAD") !== head).toBe(verdict === "approved");
  if (verdict === "approved") expect(git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
  else { expect(output).toMatch(/reject/i); expect(output).toMatch(/git commit/i); expect(output).not.toMatch(/run `kj env install` again/i); }
  expect(fs.existsSync(path.join(dir, ENV_PENDING_FILE))).toBe(false);
  expect(projectPrepared(dir)).toBe(true);
});

it.each(["approved", "rejected"])("bootstrap reviews its generated contract before a %s commit", async (verdict) => {
  const head = git("rev-parse", "HEAD");
  vi.mocked(reviewContractCommit).mockImplementation(async () => {
    if (verdict === "approved") write(".git/MARKER_APPROVED", "yes");
    return { status: verdict };
  });
  const log = logger();
  const result = await bootstrapCommand({ config: { projectDir: dir }, logger: log, deps: {
    init: async () => { generated(); return {}; }, start: async () => ({ status: "absent" }),
  } });
  expect(reviewContractCommit).toHaveBeenCalledOnce();
  expect(git("rev-parse", "HEAD") !== head).toBe(verdict === "approved");
  if (verdict === "approved") expect(git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
  else { expect(result.pending).toBe("contract"); expect(log.error.mock.calls.flat().join("\n")).toMatch(/reject.*git commit/i); }
});
