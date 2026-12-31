import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { worktreeCommand } from "../../src/commands/worktree.js";

let dir, oldPath;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const start = (slug, listCards) => worktreeCommand({ config: { projectDir: dir }, action: "start", args: [slug], flags: {}, deps: { listCards, setupLane: async () => ({}) } });
const fakeGh = (kind) => {
  const bin = path.join(dir, "bin"); fs.mkdirSync(bin, { recursive: true });
  const answer = kind === "missing" ? "exit 1" : `printf '%s\\n' '${JSON.stringify({ url: `https://github.com/example/repo/${kind}/7`, state: kind === "pull" ? "MERGED" : "OPEN", labels: [], assignees: [] })}'`;
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
};
beforeEach(() => {
  oldPath = process.env.PATH; dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6370-"));
  git("init", "-q", "-b", "main"); git("config", "user.name", "tester"); git("config", "user.email", "tester@example.test");
  git("commit", "--allow-empty", "-qm", "base");
});
afterEach(() => { process.env.PATH = oldPath; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("HU-6370 lane identity", () => {
  it.each([["pull", /pull request/i, false], ["issues", /kj hu adopt 7/i, true]])("refuses an unlisted %s before making a lane or branch", async (kind, detail, adopt) => {
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n"); fakeGh(kind);
    let error; try { await start("HU-7-words", async () => []); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/HU-7/i); expect(error.message).toMatch(detail); expect(error.message).toMatch(/kj hu add/i);
    expect(/kj hu adopt/i.test(error.message)).toBe(adopt);
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-7-words"))).toBe(false);
    expect(git("branch", "--list", "feat/HU-7-words")).toBe("");
  });
  it.each(["local", "github"])("refuses an absent card on the %s board without creating anything", async (backend) => {
    if (backend === "github") { fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n"); }
    fakeGh("missing");
    let error; try { await start("HU-7-words", async () => []); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error); expect(error.message).toMatch(/HU-7/i); expect(error.message).toMatch(/kj hu add/i);
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-7-words"))).toBe(false); expect(git("branch", "--list", "feat/HU-7-words")).toBe("");
  });
  it.each(["local", "github"])("starts a lane for a card on the %s board", async (backend) => {
    if (backend === "github") { fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n"); }
    const result = await start("HU-7-words", async () => [{ id: "HU-7", name: "MARKER_CARD", refs: [], status: "running" }]);
    expect(fs.existsSync(result.path)).toBe(true); expect(result.branch).toBe("feat/HU-7-words");
  });
  it.each(["bugfix-queue", "KJC-TSK-42-words"])("does not consult the board for %s", async (slug) => {
    const listCards = vi.fn(async () => []); const result = await start(slug, listCards);
    expect(fs.existsSync(result.path)).toBe(true); expect(listCards).not.toHaveBeenCalled();
  });
  it("starts with a warning and cause when the board is unreadable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await start("HU-7-words", async () => { throw new Error("MARKER_BOARD_OFFLINE"); });
    expect(fs.existsSync(result.path)).toBe(true); expect(warn.mock.calls.flat().join(" ")).toMatch(/HU-7.*MARKER_BOARD_OFFLINE/i);
  });
});
