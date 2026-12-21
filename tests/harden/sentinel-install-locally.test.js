// HU-5920 (codex on the review): `kj sentinel install` run from a subdirectory checks the ROOT's
// .claude/settings.local.json, the one both installers write, and writes it only once git ignores it.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { installSentinelLocally } from "../../src/harden/sentinel-hooks.js";

let tmp;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5920-subdir-")));
  // kj's own git calls read these too: no global excludes file of the machine decides what git ignores.
  vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(tmp, "no-global-gitconfig"));
  vi.stubEnv("XDG_CONFIG_HOME", path.join(tmp, "no-xdg-config"));
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(tmp, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
const local = () => path.join(tmp, ".claude", "settings.local.json");

/** A committed repo holding src/a.js and these files. */
function repo(files) {
  for (const [rel, body] of Object.entries({ "src/a.js": "export const a = 1;\n", ...files })) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.writeFileSync(path.join(tmp, rel), body);
  }
  git(tmp, "init", "-q", "-b", "main");
  git(tmp, "add", "-f", ".");
  git(tmp, "commit", "-qm", "init");
}
const installFromSubdir = () => installSentinelLocally({ projectDir: path.join(tmp, "src"), logger: { warn: () => {} } });

describe("installSentinelLocally from a subdirectory (HU-5920)", () => {
  it("refuses when git tracks the root .claude/settings.local.json, and leaves that file unchanged", () => {
    const body = `${JSON.stringify({ model: "opus" })}\n`;
    repo({ ".claude/settings.local.json": body });
    expect(installFromSubdir()).toMatchObject({ wired: false, reason: expect.stringContaining("git tracks .claude/settings.local.json") });
    expect(fs.readFileSync(local(), "utf8")).toBe(body);
    expect(fs.existsSync(path.join(tmp, "src", ".claude"))).toBe(false);
    expect(git(tmp, "status", "--porcelain").trim()).toBe("");
  });

  it("does not write the file and says why when a .gitignore line re-includes it, outranking the exclude file", () => {
    repo({ ".gitignore": "!/.claude/settings.local.json\n" });
    expect(installFromSubdir()).toMatchObject({ wired: false, reason: expect.stringMatching(/^git does not ignore \.claude\/settings\.local\.json .*\.git\/info\/exclude/) });
    expect(fs.existsSync(local())).toBe(false);
    expect(git(tmp, "status", "--porcelain").trim()).toBe("");
  });

  it("wires a clone that did not ignore the file through its exclude file, with .gitignore unchanged", () => {
    repo({ ".gitignore": "node_modules/\n" });
    expect(installFromSubdir()).toMatchObject({ wired: true });
    expect(git(tmp, "check-ignore", "-v", ".claude/settings.local.json")).toMatch(/info\/exclude:\d+:\/\.claude\/settings\.local\.json\t/);
    expect(fs.readFileSync(path.join(tmp, ".gitignore"), "utf8")).toBe("node_modules/\n");
    expect(git(tmp, "status", "--porcelain").trim()).toBe("");
  });
});
