// HU-5180: a team's hooks in another folder of the repo keep running once kj harden owns core.hooksPath.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installHooks } from "../../src/harden/harden-engine.js";
import { fakeKjPath } from "./_fake-kj.js";

const unrouted = (names) => `the team's ${names} do not run while core.hooksPath is .karajan/hooks (kj does not route those events yet)`;
const HUSKY = { folder: ".husky/_", hooks: ["pre-commit", "pre-push"], notes: [unrouted(".husky/_/post-checkout")] };
let root, repo, env;
const run = (cwd, ...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env, encoding: "utf8" });
const put = (file, text) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text, { mode: 0o755 }); };
const read = (file) => readFileSync(join(repo, file), "utf8");
const shim = (hook = "pre-commit") => join(repo, ".git/hooks", hook);
const harden = async (opts) => (await installHooks({ projectDir: repo, ...opts })).teamHooks;
const commit = (cwd = repo) => run(cwd, "commit", "-q", "--allow-empty", "-m", "feat: a change").status;
const pointAt = (folder) => run(repo, "config", "core.hooksPath", folder);
const husky = () => {
  put(".husky/_/h", 's="$(dirname "$(dirname "$0")")/$(basename "$0")"\n[ -f "$s" ] || exit 0\nsh -e "$s" "$@"\n');
  for (const hook of ["pre-commit", "pre-push", "post-checkout"]) put(`.husky/_/${hook}`, '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
  put(".husky/pre-commit", "echo team >> .git/ran\n");
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kj-team-hooks-"));
  repo = join(root, "repo");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "gitconfig")); // kj's own git calls read it too
  env = { ...process.env, PATH: fakeKjPath(root) };
  run(root, "init", "-q", "-b", "main", repo);
});
afterEach(() => vi.unstubAllEnvs() || rmSync(root, { recursive: true, force: true }));
describe("kj harden chains the team's hooks folder", () => {
  it("husky 9: only the names kj manages, the hook runs, and a second run changes no shim", async () => {
    husky();
    pointAt(".husky/_");
    expect([await harden({ dryRun: true }), existsSync(shim())]).toEqual([HUSKY, false]);
    expect(await harden()).toEqual(HUSKY);
    const first = read(".git/hooks/pre-commit");
    expect(await harden().then(() => read(".git/hooks/pre-commit"))).toBe(first);
    expect([statSync(shim()).mode & 0o111, existsSync(shim("post-checkout"))]).toEqual([0o111, false]);
    expect([commit(), read(".git/ran")]).toEqual([0, "team\n"]);
  });
  it("chains a worktree-scoped .husky and says in one line how to stop it winning over kj's", async () => {
    husky();
    run(repo, "config", "extensions.worktreeConfig", "true");
    run(repo, "config", "--worktree", "core.hooksPath", ".husky/_");
    expect(await harden()).toEqual({ ...HUSKY, notes: ["core.hooksPath set for this worktree still wins over kj's: run git config --worktree --unset core.hooksPath", ...HUSKY.notes] });
    run(repo, "config", "--worktree", "--unset", "core.hooksPath");
    expect([commit(), read(".git/ran")]).toEqual([0, "team\n"]);
  });
  it("leaves the global core.hooksPath, also as a local one naming it another way, to kj's hooks: no shim, its hook runs once", async () => {
    put(".githooks/pre-commit", "#!/bin/sh\necho team >> .git/ran\n");
    symlinkSync(join(repo, ".githooks"), join(root, "alias"));
    run(repo, "config", "--global", "core.hooksPath", join(root, "alias"));
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [] }, false]);
    pointAt("./.githooks/");
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [] }, false]);
    expect([commit(), read(".git/ran")]).toEqual([0, "team\n"]);
  });
  it("HU-5887: a .githooks folder nobody pointed at is chained; without it nothing changes; a configured folder wins", async () => {
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [] }, false]);
    put(".githooks/pre-commit", "#!/bin/sh\necho team >> .git/ran\n");
    expect(await harden()).toMatchObject({ folder: ".githooks", hooks: ["pre-commit"] });
    expect([commit(), read(".git/ran")]).toEqual([0, "team\n"]);
    husky();
    pointAt(".husky/_");
    expect(await harden()).toMatchObject({ folder: ".husky/_" });
  });
  it("a refusing hook stops the commit with its own exit code, pre-push gets its arguments and stdin, and a hook added later runs", async () => {
    put(".githooks/pre-commit", "#!/bin/sh\n[ ! -f .git/refuse ] || exit 7\n");
    put(".githooks/pre-push", '#!/bin/sh\necho "$1" > .git/pushed; cat >> .git/pushed\n');
    pointAt("./.githooks/");
    expect(await harden().then(() => commit())).toBe(0);
    run(root, "init", "-q", "--bare", "remote.git");
    expect(run(repo, "push", "-q", join(root, "remote.git"), "main")).toMatchObject({ status: 0 });
    expect(read(".git/pushed")).toMatch(/remote\.git\nrefs\/heads\/main [0-9a-f]{40} refs\/heads\/main 0{40}\n$/);
    put(".githooks/commit-msg", "#!/bin/sh\necho added > .git/added\n");
    expect([commit(), read(".git/added")]).toEqual([0, "added\n"]);
    put(".git/refuse", "");
    expect([commit(), spawnSync(shim(), [], { cwd: repo, env }).status]).toEqual([1, 7]);
  });
  it.each(["/opt/hooks", "../out", "a b", "x'$(id)", "link"])("does not chain the unsafe folder %s, and says so", async (folder) => {
    put("../out/pre-commit", "#!/bin/sh\n");
    symlinkSync(join(root, "out"), join(repo, "link"));
    pointAt(folder);
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [expect.stringContaining(JSON.stringify(folder))] }, false]);
  });
  it("from a linked worktree it uses the common .git/hooks; a folder that worktree lacks exits 0", async () => {
    husky();
    commit();
    run(repo, "worktree", "add", "-q", "../lane");
    pointAt(".husky/_");
    expect(await harden({ projectDir: join(root, "lane") })).toEqual(HUSKY);
    expect([commit(join(root, "lane")), existsSync(shim()), existsSync(join(repo, ".git/ran"))]).toEqual([0, true, false]);
  });
  it("minimal profile: shims only the hooks kj installs and names the executable hooks that do not run", async () => {
    for (const name of ["commit-msg", "pre-commit", "post-checkout", "pre-rebase", "README"]) put(`.githooks/${name}`, "#!/bin/sh\n");
    chmodSync(join(repo, ".githooks/pre-rebase"), 0o644);
    pointAt(".githooks");
    expect(await harden({ profile: "minimal" })).toEqual({ folder: ".githooks", hooks: ["commit-msg"], notes: [unrouted(".githooks/post-checkout, pre-commit")] });
    expect([existsSync(shim("commit-msg")), existsSync(shim()), existsSync(shim("post-checkout"))]).toEqual([true, false, false]);
  });
  it("keeps a .git/hooks file that is not kj's and says so", async () => {
    for (const file of [".githooks/pre-commit", ".githooks/pre-push", ".git/hooks/pre-push", ".git/hooks/commit-msg"]) put(file, "#!/bin/sh\n");
    pointAt(".githooks");
    expect(await harden()).toEqual({ folder: ".githooks", hooks: ["pre-commit"], notes: [expect.stringContaining(".githooks/pre-push is not chained")] });
    expect([existsSync(shim()), read(".git/hooks/pre-push"), read(".git/hooks/commit-msg")]).toEqual([true, "#!/bin/sh\n", "#!/bin/sh\n"]);
  });
  it("a clone hardened before, with husky installed: chains .husky/_ though core.hooksPath is already kj's", async () => {
    husky();
    pointAt(".karajan/hooks");
    expect(await harden()).toEqual(HUSKY);
    expect([commit(), read(".git/ran")]).toEqual([0, "team\n"]);
  });
  it("a clone hardened before whose global hooks folder is the recovered .husky/_: no shim, the team hook is not doubled", async () => {
    husky();
    pointAt(".karajan/hooks");
    run(repo, "config", "--global", "core.hooksPath", join(repo, ".husky/_"));
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [] }, false]);
  });
  it("a clone hardened before without husky: nothing is guessed", async () => {
    put("scripts/hooks/pre-commit", "#!/bin/sh\n");
    pointAt(".karajan/hooks");
    expect([await harden(), existsSync(shim())]).toEqual([{ folder: null, hooks: [], notes: [] }, false]);
  });
  it("keeps the folder the shims recorded on a re-run, with the clone already on kj's hooks", async () => {
    put(".githooks/pre-commit", "#!/bin/sh\n");
    pointAt(".githooks");
    await harden();
    pointAt(".karajan/hooks");
    expect([(await harden()).folder, existsSync(shim())]).toEqual([".githooks", true]);
  });
  it("when the team folder is gone kj's shims are removed, a foreign hook stays, and --dry-run removes nothing", async () => {
    put(".githooks/pre-commit", "#!/bin/sh\n");
    pointAt(".githooks");
    await harden();
    put(".git/hooks/pre-push", "#!/bin/sh\n");
    rmSync(join(repo, ".githooks"), { recursive: true });
    pointAt(".karajan/hooks");
    await harden({ dryRun: true });
    expect(existsSync(shim())).toBe(true);
    expect(await harden()).toEqual({ folder: null, hooks: [], notes: [] });
    expect([existsSync(shim()), existsSync(shim("commit-msg")), read(".git/hooks/pre-push")]).toEqual([false, false, "#!/bin/sh\n"]);
  });
});
