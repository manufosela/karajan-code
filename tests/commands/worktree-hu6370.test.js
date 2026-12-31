import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { worktreeCommand } from "../../src/commands/worktree.js";

let dir, oldPath;
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const start = (slug, listCards) => worktreeCommand({ config: { projectDir: dir }, action: "start", args: [slug], flags: {}, deps: { listCards, setupLane: async () => ({}) } });
const fakeGh = (kind, labels = []) => {
  const bin = path.join(dir, "bin"); fs.mkdirSync(bin, { recursive: true });
  const answer = kind === "missing" ? `printf '%s\\n' 'GraphQL: Could not resolve to an issue or pull request with the number of 7. (repository.issue)' >&2; exit 1` : kind === "error" ? `printf '%s' ${JSON.stringify(labels)} >&2; exit 1` : `printf '%s\\n' '${JSON.stringify({ url: `https://github.com/example/repo/${kind}/7`, state: kind === "pull" ? "MERGED" : "OPEN", labels: labels.map((name) => ({ name })), assignees: [] })}'`;
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${path.join(dir, "gh-args")}'\n${answer}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
};
beforeEach(() => {
  oldPath = process.env.PATH; dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6370-"));
  git("init", "-q", "-b", "main"); git("config", "user.name", "tester"); git("config", "user.email", "tester@example.test");
  git("commit", "--allow-empty", "-qm", "base");
});
afterEach(() => { process.env.PATH = oldPath; vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("HU-6370 lane identity", () => {
  it.each(["HU-7-words", "HU-7-A-words"])("starts %s when its labelled issue is absent from the board listing", async (slug) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n");
    fakeGh("issues", ["kj:hu"]);
    const result = await start(slug, async () => []);
    expect(fs.existsSync(result.path)).toBe(true);
    expect(result.branch).toBe(`feat/${slug}`);
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/HU-7/i);
    expect(fs.readFileSync(path.join(dir, "gh-args"), "utf8").split("\n")).toEqual(expect.arrayContaining(["-R", "example/repo"]));
  });
  it("refuses a zero-padded local id even if the corresponding GitHub issue is a card", async () => {
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n");
    fakeGh("issues", ["kj:hu"]);
    let error; try { await start("HU-0007-words", async () => []); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/HU-0007/i); expect(error.message).toMatch(/kj hu add/i); expect(error.message).not.toMatch(/kj hu adopt/i);
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-0007-words"))).toBe(false);
    expect(git("branch", "--list", "feat/HU-0007-words")).toBe("");
    expect(fs.existsSync(path.join(dir, "gh-args"))).toBe(false);
  });
  it("refuses a pull request even when it carries the card label", async () => {
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n");
    fakeGh("pull", ["kj:hu"]);
    let error; try { await start("HU-7-words", async () => []); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/pull request/i); expect(error.message).toMatch(/kj hu add/i); expect(error.message).not.toMatch(/kj hu adopt/i);
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-7-words"))).toBe(false);
    expect(git("branch", "--list", "feat/HU-7-words")).toBe("");
    expect(fs.readFileSync(path.join(dir, "gh-args"), "utf8").split("\n")).toEqual(expect.arrayContaining(["-R", "example/repo"]));
  });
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
    if (backend === "local") expect(fs.existsSync(path.join(dir, "gh-args"))).toBe(false);
  });
  it.each([
    "error connecting to api.github.com",
    "GraphQL: Could not resolve to a Repository with the name 'example/repo'. (repository)",
    "",
  ])("starts with a warning when the issue lookup fails: %s", async (cause) => {
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/repo\n");
    fakeGh("error", cause);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(start("HU-7-words", async () => [])).resolves.toMatchObject({ branch: "feat/HU-7-words" });
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-7-words"))).toBe(true);
    expect(warn.mock.calls.flat().join(" ")).toContain("HU-7");
    if (cause) expect(warn.mock.calls.flat().join(" ")).toContain(cause);
    expect(fs.existsSync(path.join(dir, "gh-args"))).toBe(true);
  });
  it("starts with a warning when the board configuration cannot be read", async () => {
    fs.mkdirSync(path.join(dir, ".karajan")); fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: [invalid\n");
    fakeGh("missing");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(start("HU-7-words", async () => [])).resolves.toMatchObject({ branch: "feat/HU-7-words" });
    expect(fs.existsSync(path.join(dir, ".kj/worktrees/HU-7-words"))).toBe(true);
    expect(warn.mock.calls.flat().join(" ")).toMatch(/HU-7/i);
    expect(warn.mock.calls.flat().join(" ")).toMatch(/yaml|board\.yml|invalid|unexpected/i);
    expect(fs.existsSync(path.join(dir, "gh-args"))).toBe(false);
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
