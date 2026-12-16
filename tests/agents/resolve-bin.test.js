import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
vi.mock("node:fs", () => ({ existsSync: vi.fn(), readdirSync: vi.fn() }));

const { execFileSync } = await import("node:child_process");
const { existsSync, readdirSync } = await import("node:fs");
const { resolveBin, clearBinCache } = await import("../../src/agents/resolve-bin.js");

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const originalPathext = process.env.PATHEXT;

function setPlatform(value) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

const NPM_DIR = String.raw`C:\Users\u\AppData\Roaming\npm`;

describe("resolveBin", () => {
  beforeEach(() => {
    clearBinCache();
    vi.mocked(execFileSync).mockReset();
    vi.mocked(existsSync).mockReset().mockReturnValue(false);
    vi.mocked(readdirSync).mockReset().mockImplementation(() => { throw new Error("ENOENT"); });
    delete process.env.PATHEXT;
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", originalPlatform);
    if (originalPathext === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = originalPathext;
  });

  describe("on win32", () => {
    beforeEach(() => setPlatform("win32"));

    it("skips the extensionless npm sh shim and returns the .cmd", () => {
      vi.mocked(execFileSync).mockReturnValue(
        `${NPM_DIR}\\claude\r\n${NPM_DIR}\\claude.cmd\r\n${NPM_DIR}\\claude.ps1\r\n`,
      );
      expect(resolveBin("claude")).toBe(`${NPM_DIR}\\claude.cmd`);
      expect(execFileSync).toHaveBeenCalledWith("where", ["claude"], expect.any(Object));
    });

    it("returns an .exe found by where (git, agy)", () => {
      vi.mocked(execFileSync).mockReturnValue(String.raw`C:\Program Files\Git\cmd\git.exe` + "\r\n");
      expect(resolveBin("git")).toBe(String.raw`C:\Program Files\Git\cmd\git.exe`);
    });

    it("never returns an extensionless line, and the known-dirs search skips extensionless files", () => {
      vi.mocked(execFileSync).mockReturnValue(`${NPM_DIR}\\codex\r\n`);
      vi.mocked(existsSync).mockImplementation((p) => !/\.\w+$/.test(p) || p.endsWith("codex.cmd"));
      const resolved = resolveBin("codex");
      expect(resolved).toMatch(/codex\.cmd$/);
      const checked = vi.mocked(existsSync).mock.calls.map(([p]) => p);
      expect(checked.every((p) => /\.(cmd|exe|bat|com)$/i.test(p))).toBe(true);
    });

    it("falls back to the bare name when nothing executable is found", () => {
      vi.mocked(execFileSync).mockReturnValue(`${NPM_DIR}\\codex\r\n`);
      vi.mocked(existsSync).mockImplementation((p) => !/\.\w+$/.test(p));
      expect(resolveBin("codex")).toBe("codex");
    });

    it("honours PATHEXT case-insensitively", () => {
      process.env.PATHEXT = ".exe;.Ps1";
      vi.mocked(execFileSync).mockReturnValue(
        `${NPM_DIR}\\claude\r\n${NPM_DIR}\\claude.cmd\r\n${NPM_DIR}\\claude.PS1\r\n`,
      );
      expect(resolveBin("claude")).toBe(`${NPM_DIR}\\claude.PS1`);
    });
  });

  describe("on linux", () => {
    beforeEach(() => setPlatform("linux"));

    it("returns the first which line as today", () => {
      vi.mocked(execFileSync).mockReturnValue("/usr/local/bin/claude\n/usr/bin/claude\n");
      expect(resolveBin("claude")).toBe("/usr/local/bin/claude");
      expect(execFileSync).toHaveBeenCalledWith("which", ["claude"], expect.any(Object));
    });

    it("tries the bare name in known directories", () => {
      vi.mocked(execFileSync).mockImplementation(() => { throw new Error("not found"); });
      vi.mocked(existsSync).mockImplementation((p) => p === "/usr/local/bin/claude");
      expect(resolveBin("claude")).toBe("/usr/local/bin/claude");
    });
  });
});
