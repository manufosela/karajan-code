// HU-6214: giveLaneHooks copies uncommitted .karajan/hooks into a lane with a self-ignoring .gitignore,
// never overwrites tracked hooks, and laneWithoutHooks flags lanes missing them.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { pendingSeal } from "../../src/harden/pending-seal.js";

let mod, root, dir, lanePath;

const gitIn = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const putHook = (base, name, body, mode = 0o755) => {
  const file = path.join(base, ".karajan", "hooks", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
  fs.chmodSync(file, mode);
  return file;
};
const makeLane = (slug = "lane-1") => {
  const p = path.join(root, "lanes", slug);
  gitIn(dir, "worktree", "add", "--no-track", "-q", "-b", `feat/${slug}`, p, "main");
  return p;
};

beforeAll(async () => {
  mod = await import("../../src/hu/lane-hooks.js").catch(() => ({}));
});

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6214-lh-")));
  dir = path.join(root, "repo");
  fs.mkdirSync(dir, { recursive: true });
  gitIn(dir, "init", "-q", "-b", "main");
  gitIn(dir, "config", "user.name", "tester");
  gitIn(dir, "config", "user.email", "tester@example.com");
  fs.writeFileSync(path.join(dir, "a.js"), "export const MARKER_A = 1;\n");
  gitIn(dir, "add", "a.js");
  gitIn(dir, "commit", "-qm", "chore: seed");
  gitIn(dir, "config", "core.hooksPath", ".karajan/hooks");
  lanePath = makeLane();
});

afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe("HU-6214: giveLaneHooks", () => {
  it("copies uncommitted hooks with matching bytes and mode and writes a self-ignoring .gitignore", () => {
    expect(mod.giveLaneHooks).toBeTypeOf("function");
    const pre = putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_PRE\n", 0o755);
    const msg = putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_MSG\n", 0o644);
    const res = mod.giveLaneHooks({ mainDir: dir, lanePath });
    expect(res.missing).toBe(false);
    expect(res.given.toSorted()).toEqual(["commit-msg", "pre-commit"]);
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/pre-commit"))).toEqual(fs.readFileSync(pre));
    expect(fs.statSync(path.join(lanePath, ".karajan/hooks/pre-commit")).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/commit-msg"))).toEqual(fs.readFileSync(msg));
    expect(fs.statSync(path.join(lanePath, ".karajan/hooks/commit-msg")).mode & 0o777).toBe(0o644);
    const giLines = fs.readFileSync(path.join(lanePath, ".karajan/hooks/.gitignore"), "utf8").split("\n");
    expect(giLines[0]).toMatch(/kj/i);
    expect(giLines[0]).toBe(mod.HOOKS_MARKER);
    expect(giLines[1]).toBe("*");
    expect(gitIn(lanePath, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("refreshes existing copies when run again", () => {
    expect(mod.giveLaneHooks).toBeTypeOf("function");
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V1\n", 0o644);
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V2\n", 0o755);
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: ["pre-commit"], missing: false });
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/pre-commit"), "utf8")).toContain("MARKER_V2");
    expect(fs.statSync(path.join(lanePath, ".karajan/hooks/pre-commit")).mode & 0o777).toBe(0o755);
  });

  it("drops copies the main checkout no longer has while keeping edited and retained hooks", () => {
    const hooks = path.join(lanePath, ".karajan/hooks"), edited = "#!/bin/sh\necho MARKER_EDITED\n";
    for (const n of ["pre-commit", "commit-msg", "post-merge"]) putHook(dir, n, `#!/bin/sh\necho MARKER_${n}\n`);
    mod.giveLaneHooks({ mainDir: dir, lanePath }); fs.writeFileSync(path.join(hooks, "commit-msg"), edited);
    fs.rmSync(path.join(dir, ".karajan/hooks/commit-msg")); fs.rmSync(path.join(dir, ".karajan/hooks/post-merge"));
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: ["pre-commit"], missing: false });
    expect(fs.existsSync(path.join(hooks, "post-merge"))).toBe(false);
    expect(fs.readFileSync(path.join(hooks, "commit-msg"), "utf8")).toBe(edited); expect(fs.readFileSync(path.join(hooks, "pre-commit"), "utf8")).toContain("MARKER_pre-commit");
  });

  it("never overwrites a hook tracked by git in the lane", () => {
    expect(mod.giveLaneHooks).toBeTypeOf("function");
    putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER_TRACKED\n", 0o755);
    gitIn(lanePath, "add", "-f", ".karajan/hooks/pre-commit"); gitIn(lanePath, "commit", "-q", "--no-verify", "-m", "chore: track hook");
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_MAIN\n", 0o755);
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: [], missing: false });
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/pre-commit"), "utf8")).toContain("MARKER_TRACKED");
  });

  it("returns { given: [], missing: false } when lane hooks are tracked by git even if main has no hooks folder", () => {
    putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER_TRACKED\n", 0o755);
    gitIn(lanePath, "add", "-f", ".karajan/hooks/pre-commit"); gitIn(lanePath, "commit", "-q", "--no-verify", "-m", "chore: track hook");
    expect(fs.existsSync(path.join(dir, ".karajan", "hooks"))).toBe(false);
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: [], missing: false });
  });

  it("returns empty when core.hooksPath is unset or other, and missing: true when main has none", () => {
    expect(mod.giveLaneHooks).toBeTypeOf("function");
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: [], missing: true });
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER\n");
    gitIn(dir, "config", "core.hooksPath", ".githooks");
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: [], missing: false });
    gitIn(dir, "config", "--unset", "core.hooksPath");
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath })).toEqual({ given: [], missing: false });
    expect(fs.existsSync(path.join(lanePath, ".karajan/hooks/pre-commit"))).toBe(false);
  });

  it("refuses an untracked custom hook in the lane without writing .gitignore or copying other hooks", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_MAIN\n");
    putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_MSG\n");
    putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER_CUSTOM\n");
    expect(() => mod.giveLaneHooks({ mainDir: dir, lanePath })).toThrow(/pre-commit/);
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/pre-commit"), "utf8")).toContain("MARKER_CUSTOM");
    expect(fs.existsSync(path.join(lanePath, ".karajan/hooks/.gitignore"))).toBe(false);
    expect(fs.existsSync(path.join(lanePath, ".karajan/hooks/commit-msg"))).toBe(false);
  });

  it("refuses a copied hook edited in the lane without changing .gitignore or copying other hooks", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V1\n");
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    const giBefore = fs.readFileSync(path.join(lanePath, ".karajan/hooks/.gitignore"), "utf8");
    putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER_EDITED\n");
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V2\n");
    putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_MSG\n");
    expect(() => mod.giveLaneHooks({ mainDir: dir, lanePath })).toThrow(/pre-commit/);
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/pre-commit"), "utf8")).toContain("MARKER_EDITED");
    expect(fs.readFileSync(path.join(lanePath, ".karajan/hooks/.gitignore"), "utf8")).toBe(giBefore);
    expect(fs.existsSync(path.join(lanePath, ".karajan/hooks/commit-msg"))).toBe(false);
  });

  it("returns missing: true when the main checkout has only a README in hooks", () => {
    putHook(dir, "README", "hooks readme\n", 0o644);
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath }).missing).toBe(true);
  });

  it.skipIf(process.platform === "win32").each([
    ["dangling .karajan/hooks/.gitignore", ".karajan/hooks/.gitignore", "dangling"],
    ["marked .karajan/hooks/.gitignore", ".karajan/hooks/.gitignore", "marked"],
    ["symlinked .karajan/hooks folder", ".karajan/hooks", "dir"],
  ])("refuses to write through a symlink (%s)", (_label, linkRel, kind) => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_MAIN\n");
    const outside = path.join(root, `outside-${kind}`);
    const initial = `${mod.HOOKS_MARKER}\n*\n`;
    if (kind === "marked") fs.writeFileSync(outside, initial);
    if (kind === "dir") fs.mkdirSync(outside);
    const linkPath = path.join(lanePath, linkRel);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(outside, linkPath);
    expect(() => mod.giveLaneHooks({ mainDir: dir, lanePath })).toThrow(linkRel);
    expect(fs.readdirSync(path.join(lanePath, ".karajan/hooks"))).toEqual(kind === "dir" ? [] : [".gitignore"]);
    if (kind === "dangling") expect(fs.existsSync(outside)).toBe(false);
    if (kind === "marked") expect(fs.readFileSync(outside, "utf8")).toBe(initial);
    if (kind === "dir") expect(fs.readdirSync(outside)).toEqual([]);
  });

  it("finishes an interrupted refresh when renameSync fails once on the second hook", () => {
    const hooksDir = path.join(lanePath, ".karajan", "hooks"), gi = path.join(hooksDir, ".gitignore");
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V1\n"); putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_V1\n");
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    const giBefore = fs.readFileSync(gi);
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_V2\n"); putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_V2\n");
    const targets = new Set(["commit-msg", "pre-commit"].map((n) => path.join(hooksDir, n)));
    const origRename = fs.renameSync; let seen = 0;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (targets.has(path.resolve(String(to))) && ++seen === 2) throw new Error("MARKER_FAIL");
      return origRename(from, to);
    });
    expect(() => mod.giveLaneHooks({ mainDir: dir, lanePath })).toThrow();
    spy.mockRestore();
    expect(fs.readFileSync(gi)).toEqual(giBefore);
    expect(fs.readdirSync(hooksDir).toSorted()).toEqual([".gitignore", "commit-msg", "pre-commit"]);
    expect(mod.giveLaneHooks({ mainDir: dir, lanePath }).given.toSorted()).toEqual(["commit-msg", "pre-commit"]);
    expect(fs.readFileSync(path.join(hooksDir, "pre-commit"), "utf8")).toContain("MARKER_V2");
    expect(fs.readFileSync(path.join(hooksDir, "commit-msg"), "utf8")).toContain("MARKER_V2");
    expect(mod.isLaneHooksCopy(lanePath, path.join(".karajan", "hooks", "pre-commit"))).toBe(true);
    expect(mod.isLaneHooksCopy(lanePath, path.join(".karajan", "hooks", "commit-msg"))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("refuses a hook filename with a line break without writing .gitignore or any hook", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_PRE\n"); putHook(dir, "bad\nhook", "#!/bin/sh\necho MARKER_BAD\n");
    const hooksDir = path.join(lanePath, ".karajan", "hooks");
    expect(() => mod.giveLaneHooks({ mainDir: dir, lanePath })).toThrow();
    expect(fs.existsSync(path.join(hooksDir, ".gitignore"))).toBe(false);
    expect(fs.existsSync(hooksDir) ? fs.readdirSync(hooksDir) : []).toEqual([]);
  });
});

describe("HU-6214: laneWithoutHooks", () => {
  it("returns null outside a lane, when core.hooksPath is unset/other, or when hooks exist", () => {
    expect(mod.laneWithoutHooks).toBeTypeOf("function");
    expect(mod.laneWithoutHooks(dir)).toBeNull();
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER\n");
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    const sub = path.join(lanePath, "src");
    fs.mkdirSync(sub, { recursive: true });
    expect(mod.laneWithoutHooks(lanePath)).toBeNull();
    expect(mod.laneWithoutHooks(sub)).toBeNull();
    const emptyLane = makeLane("lane-2");
    gitIn(dir, "config", "core.hooksPath", ".githooks");
    expect(mod.laneWithoutHooks(emptyLane)).toBeNull();
    gitIn(dir, "config", "--unset", "core.hooksPath");
    expect(mod.laneWithoutHooks(emptyLane)).toBeNull();
  });

  it("returns one line naming the lane and kj worktree hooks when hooks are missing, even from a subfolder", () => {
    expect(mod.laneWithoutHooks).toBeTypeOf("function");
    const sub = path.join(lanePath, "nested", "pkg");
    fs.mkdirSync(sub, { recursive: true });
    for (const target of [lanePath, sub]) {
      const msg = mod.laneWithoutHooks(target);
      expect(msg).toBeTypeOf("string");
      expect(msg).not.toContain("\n");
      expect(msg).toContain("lane-1");
      expect(msg).toMatch(/no .*hooks/i);
      expect(msg).toContain("kj worktree hooks");
      expect(mod.HOOKS_FIX).toBe("kj worktree hooks"); expect(msg).toBe(mod.noHooksLine(lanePath));
    }
  });

  it("isLaneHooksCopy and dropKjHooksIgnore track kj-marked .gitignore, and assertLaneHooks throws only in a hookless lane", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER\n");
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    const rel = path.join(".karajan", "hooks", "pre-commit"), gi = path.join(lanePath, ".karajan", "hooks", ".gitignore");
    expect(mod.isLaneHooksCopy(lanePath, rel)).toBe(true);
    expect(mod.isLaneHooksCopy(lanePath, "a.js")).toBe(false);
    mod.dropKjHooksIgnore(lanePath); expect(fs.existsSync(gi)).toBe(false);
    expect(mod.isLaneHooksCopy(lanePath, rel)).toBe(false);
    fs.writeFileSync(gi, "# custom\n*\n"); mod.dropKjHooksIgnore(lanePath); expect(fs.existsSync(gi)).toBe(true);
    expect(() => mod.assertLaneHooks(dir)).not.toThrow();
    expect(() => mod.assertLaneHooks(lanePath)).not.toThrow();
    fs.rmSync(path.join(lanePath, ".karajan", "hooks"), { recursive: true, force: true });
    expect(() => mod.assertLaneHooks(lanePath)).toThrow(mod.noHooksLine(lanePath));
  });

  it("flags a lane whose hooks folder holds only a README", () => {
    putHook(lanePath, "README", "notes\n", 0o644);
    expect(mod.laneWithoutHooks(lanePath)).toBe(mod.noHooksLine(lanePath));
    putHook(lanePath, "pre-push", "#!/bin/sh\necho MARKER\n", 0o755); expect(mod.laneWithoutHooks(lanePath)).toBe(mod.noHooksLine(lanePath));
  });

  it.skipIf(process.platform === "win32")("flags a lane whose pre-commit is not executable", () => {
    putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER\n", 0o644);
    expect(mod.laneWithoutHooks(lanePath)).toBe(mod.noHooksLine(lanePath));
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("flags a lane whose pre-commit has mode 0o641 (not executable by owner)", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER\n", 0o755);
    const laneHook = putHook(lanePath, "pre-commit", "#!/bin/sh\necho MARKER\n", 0o641);
    expect(fs.statSync(laneHook).mode & 0o777).toBe(0o641);
    expect(mod.laneWithoutHooks(lanePath)).toBe(mod.noHooksLine(lanePath));
  });

  it("flags post-merge alone when main has executable pre-commit, and accepts matching commit-msg alone", () => {
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER\n", 0o755);
    putHook(lanePath, "post-merge", "#!/bin/sh\necho MARKER\n", 0o755);
    expect(mod.laneWithoutHooks(lanePath)).toBe(mod.noHooksLine(lanePath));
    fs.rmSync(path.join(dir, ".karajan/hooks"), { recursive: true, force: true });
    fs.rmSync(path.join(lanePath, ".karajan/hooks"), { recursive: true, force: true });
    putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER\n", 0o755);
    putHook(lanePath, "commit-msg", "#!/bin/sh\necho MARKER\n", 0o755);
    expect(mod.laneWithoutHooks(lanePath)).toBeNull();
  });

  it("dropLaneHooksCopies removes kj's .gitignore alone, leaves every file, and returns managed copy names", () => {
    expect(mod.dropLaneHooksCopies).toBeTypeOf("function");
    putHook(dir, "pre-commit", "#!/bin/sh\necho MARKER_PRE\n");
    putHook(dir, "commit-msg", "#!/bin/sh\necho MARKER_MSG\n");
    mod.giveLaneHooks({ mainDir: dir, lanePath });
    const pre = path.join(lanePath, ".karajan/hooks/pre-commit");
    const edited = path.join(lanePath, ".karajan/hooks/commit-msg");
    const helper = putHook(lanePath, "helper.sh", "#!/bin/sh\necho MARKER_HELPER\n");
    fs.writeFileSync(edited, "#!/bin/sh\necho MARKER_EDITED\n");
    expect(mod.dropLaneHooksCopies(lanePath)).toEqual(["pre-commit"]);
    expect(pendingSeal(lanePath)).toEqual([".karajan/hooks/pre-commit"]);
    const gi = path.join(lanePath, ".karajan/hooks/.gitignore");
    expect(fs.existsSync(gi)).toBe(false);
    expect(fs.existsSync(pre)).toBe(true);
    expect(fs.readFileSync(pre, "utf8")).toContain("MARKER_PRE");
    expect(fs.existsSync(edited)).toBe(true);
    expect(fs.readFileSync(edited, "utf8")).toContain("MARKER_EDITED");
    expect(fs.existsSync(helper)).toBe(true);
    expect(fs.readFileSync(helper, "utf8")).toContain("MARKER_HELPER");
    fs.writeFileSync(gi, "# custom\n*\n");
    expect(mod.dropLaneHooksCopies(lanePath)).toEqual([]);
    expect(fs.readFileSync(gi, "utf8")).toBe("# custom\n*\n");
    expect(fs.readFileSync(pre, "utf8")).toContain("MARKER_PRE");
  });
});
