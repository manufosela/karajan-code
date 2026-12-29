import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/harden/contract-review.js", () => ({ reviewContractCommit: vi.fn(async () => ({ status: "approved" })) }));
vi.mock("../../src/environment/board-access.js", () => ({ verifyBoardAccess: vi.fn(() => ({ ok: true, backend: "hu-board" })) }));
vi.mock("../../src/environment/mcp-wiring.js", () => ({ installProjectMcp: vi.fn() }));
vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn() }));
vi.mock("../../src/commands/review-gate.js", () => ({ reviewGateCommand: vi.fn(async () => ({ installed: true, enforced: true })) }));
vi.mock("../../src/commands/rag.js", () => ({ ragIndexCommand: vi.fn(async () => ({ indexed: 1, files: 1 })) }));

import { hardenCommand } from "../../src/commands/harden.js";
import { ragIndexCommand } from "../../src/commands/rag.js";
import { installProjectMcp } from "../../src/environment/mcp-wiring.js";
import { verifyBoardAccess } from "../../src/environment/board-access.js";
import { OWNERSHIP_FILE, ownedByKj, recordOwned } from "../../src/environment/contract-ownership.js";
import { envInstallCommand } from "../../src/commands/env.js";
import { bootstrapCommand } from "../../src/commands/bootstrap.js";
import { goCommand } from "../../src/commands/go.js";
import { writeIdentity, identityPath } from "../../src/identity/store.js";
import { ENV_PENDING_FILE, markEnvPending } from "../../src/environment/env-pending.js";

let dir;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const write = (rel, content) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content); };
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6277-unit-"));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.test");
  write(".karajan/review-gate", "enabled\n");
  write("CLAUDE.md", "# MARKER_BASE_CLAUDE\n");
  git("add", ".");
  git("commit", "-qm", "chore: initial");
  git("checkout", "-qb", "chore/setup");
  vi.mocked(hardenCommand).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(verifyBoardAccess).mockReset().mockReturnValue({ ok: true, backend: "hu-board" });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("HU-6277 content ownership, identity exclude, and bootstrap/go", () => {
  it("tracks kj-written contract files by sha256 next to env-install-pending and drops ownership on 1-byte edit", async () => {
    write(".gitignore", "node_modules/\n# MARKER_PERSON_PREEXISTING\n");
    vi.mocked(hardenCommand).mockResolvedValueOnce({ ok: true, identityPending: "no identity", identityCommand: "kj identity set" });
    const first = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } });
    expect(first.exitCode).toBe(3);
    const pendingDir = path.dirname(path.join(dir, ENV_PENDING_FILE));
    const localState = fs.readdirSync(pendingDir).filter((f) => f !== "review-gate");
    expect(localState.length).toBeGreaterThan(0);
    const karajanStatus = git("status", "--porcelain", "--untracked-files=all").split("\n").filter((l) => l.includes(".karajan/"));
    expect(karajanStatus).toEqual([]);

    const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    write("AGENTS.md", `${agents}X`); // 1-byte edit makes AGENTS.md the person's
    const second = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } });
    expect(second.exitCode).toBeUndefined();
    expect(git("status", "--porcelain")).toMatch(/\.gitignore/);
    expect(git("status", "--porcelain")).toMatch(/AGENTS\.md/);
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("node_modules/\n# MARKER_PERSON_PREEXISTING\n");
  });

  it("commits untracked kj-written AGENTS.md on second run when bytes still match the local record", async () => {
    vi.mocked(hardenCommand).mockResolvedValueOnce({ ok: true, identityPending: "no identity", identityCommand: "kj identity set" });
    expect((await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } })).exitCode).toBe(3);
    const second = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } });
    expect(second.exitCode).toBeUndefined();
    expect(git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
  });

  it("writeIdentity skips .gitignore when ignored, uses .git/info/exclude when not, keeps non-git behavior, and ignores first", () => {
    write(".gitignore", ".karajan/*\n");
    writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" });
    expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe(".karajan/*\n");

    fs.rmSync(path.join(dir, ".gitignore"));
    fs.rmSync(identityPath(dir));
    writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" });
    expect(fs.existsSync(path.join(dir, ".gitignore"))).toBe(false);
    expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain("identity.local.yml");

    fs.rmSync(identityPath(dir));
    fs.rmSync(path.join(dir, ".git", "info", "exclude"), { force: true });
    fs.mkdirSync(path.join(dir, ".git", "info", "exclude"));
    expect(() => writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" })).toThrow();
    expect(fs.existsSync(identityPath(dir))).toBe(false);

    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "kj-plain-id-"));
    try {
      writeIdentity(plain, { gh_user: "u", git_email: "u@e.test" });
      expect(fs.readFileSync(path.join(plain, ".gitignore"), "utf8")).toContain(".karajan/identity.local.yml");
    } finally { fs.rmSync(plain, { recursive: true, force: true }); }
  });

  it("keeps kj bootstrap and kj go working through envInstallCommand and commitContractReviewed", async () => {
    write(".karajan/kj.config.yml", "roles:\n  coder:\n    provider: claude\n");
    await markEnvPending(dir);
    vi.mocked(hardenCommand).mockResolvedValueOnce({ ok: true, identityPending: "no identity", identityCommand: "kj identity set" });
    const goFail = await goCommand({ config: { projectDir: dir, hu_board: { enabled: false }, rag: {} }, logger: logger(), deps: { detect: async () => [{ name: "claude", label: "Claude", installed: true, authenticated: true }], board: async () => {}, launch: async () => 0 } });
    expect(goFail).toBe(1);

    writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" });
    const bootOk = await bootstrapCommand({ config: { projectDir: dir, rag: {} }, logger: logger(), flags: { noRag: true }, deps: { env: ({ config }) => envInstallCommand({ config, flags: { rag: false } }), start: async () => ({ status: "absent" }) } });
    expect(bootOk.ok).toBe(true);
    expect(git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
  });

  it("replaces a symlinked ownership file without writing through to the outside target", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6277-out-"));
    try {
      const target = path.join(outside, "target.json");
      fs.writeFileSync(target, "MARKER_OUTSIDE_FILE_HU6277\n");
      write("AGENTS.md", "# MARKER_AGENTS_HU6277\n");
      fs.symlinkSync(target, path.join(dir, OWNERSHIP_FILE));
      await recordOwned(dir, ["AGENTS.md"]);
      expect(fs.readFileSync(target, "utf8")).toBe("MARKER_OUTSIDE_FILE_HU6277\n");
      expect(fs.lstatSync(path.join(dir, OWNERSHIP_FILE)).isFile()).toBe(true);
      expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it("leaves an outside folder untouched when .karajan itself is a symlink", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6277-outdir-"));
    try {
      const target = path.join(outside, "env-install-written.json");
      fs.writeFileSync(target, "MARKER_OUTSIDE_DIR_HU6277\n");
      write("AGENTS.md", "# MARKER_AGENTS_HU6277\n");
      fs.rmSync(path.join(dir, ".karajan"), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(dir, ".karajan"));
      await recordOwned(dir, ["AGENTS.md"]).catch(() => {});
      expect(fs.readdirSync(outside)).toEqual(["env-install-written.json"]);
      expect(fs.readFileSync(target, "utf8")).toBe("MARKER_OUTSIDE_DIR_HU6277\n");
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it("records written contract files when envInstallCommand throws after a step and keeps the error", async () => {
    const boom = new Error("MARKER_BOARD_BOOM_HU6277");
    vi.mocked(verifyBoardAccess).mockImplementationOnce(() => { throw boom; });
    await expect(envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } })).rejects.toBe(boom);
    expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set(["AGENTS.md"]));
    const second = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } });
    expect(second.exitCode).toBeUndefined();
    expect(git("show", "--format=", "--name-only", "HEAD")).toContain("AGENTS.md");
  });

  it("reads no ownership record through a symlinked file or .karajan directory", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6277-read-"));
    try {
      const content = "# MARKER_AGENTS_READ_HU6277\n";
      write("AGENTS.md", content);
      fs.writeFileSync(path.join(outside, "env-install-written.json"), JSON.stringify({ "AGENTS.md": createHash("sha256").update(content).digest("hex") }));
      fs.symlinkSync(path.join(outside, "env-install-written.json"), path.join(dir, OWNERSHIP_FILE));
      expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
      fs.rmSync(path.join(dir, ".karajan"), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(dir, ".karajan"));
      expect(ownedByKj(dir, ["AGENTS.md"])).toEqual(new Set());
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it.each(["client[1]", "#demo", "!demo", " demo"])("writeIdentity ignores identity.local.yml in subfolder %j", (folder) => {
    const sub = path.join(dir, folder);
    fs.mkdirSync(sub);
    expect(() => writeIdentity(sub, { gh_user: "u", git_email: "u@e.test" })).not.toThrow();
    expect(fs.existsSync(identityPath(sub))).toBe(true);
    expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain("identity.local.yml");
  });

  it.each([true, false])("keeps AGENTS.md out of the contract commit when edited during install (leftover=%s)", async (leftover) => {
    vi.mocked(installProjectMcp).mockImplementationOnce(() => write(".mcp.json", "{}\n"));
    if (leftover) {
      vi.mocked(hardenCommand).mockResolvedValueOnce({ ok: true, identityPending: "no identity", identityCommand: "kj identity set" });
      expect((await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: { rag: false } })).exitCode).toBe(3);
    }
    vi.mocked(ragIndexCommand).mockImplementationOnce(async () => {
      fs.appendFileSync(path.join(dir, "AGENTS.md"), "X");
      return { indexed: 1, files: 1 };
    });
    const res = await envInstallCommand({ config: { projectDir: dir, rag: {} }, flags: {} });
    expect(res.exitCode).toBeUndefined();
    const committed = git("show", "--format=", "--name-only", "HEAD");
    expect(committed).toContain(".mcp.json");
    expect(committed).not.toContain("AGENTS.md");
    expect(git("status", "--porcelain")).toMatch(/AGENTS\.md/);
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8").endsWith("X")).toBe(true);
  });

  it.skipIf(process.platform === "win32")("refuses symlinked .git/info/exclude until it already ignores identity", () => {
    const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6277-exc-")), "exclude");
    try {
      fs.writeFileSync(target, "# MARKER_OUTSIDE_EXCLUDE_HU6277\n");
      fs.rmSync(path.join(dir, ".git", "info", "exclude"), { force: true }); fs.symlinkSync(target, path.join(dir, ".git", "info", "exclude"));
      expect(() => writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" })).toThrow();
      expect(fs.readFileSync(target, "utf8")).toBe("# MARKER_OUTSIDE_EXCLUDE_HU6277\n");
      expect(fs.existsSync(identityPath(dir))).toBe(false);
      fs.appendFileSync(target, "**/.karajan/identity.local.yml\n");
      expect(() => writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" })).not.toThrow();
      expect(fs.existsSync(identityPath(dir))).toBe(true);
    } finally { fs.rmSync(path.dirname(target), { recursive: true, force: true }); }
  });

  it("writes the exclude line only once when writeIdentity fails repeatedly against a negating .gitignore", () => {
    write(".gitignore", "!/.karajan/\n!/.karajan/identity.local.yml\n");
    expect(() => writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" })).toThrow();
    expect(() => writeIdentity(dir, { gh_user: "u", git_email: "u@e.test" })).toThrow();
    const lines = fs.readFileSync(path.join(dir, ".git", "info", "exclude"), "utf8").split("\n");
    expect(lines.filter((l) => l.trim() === "**/.karajan/identity.local.yml")).toHaveLength(1);
  });
});
