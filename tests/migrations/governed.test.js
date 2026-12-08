// HU-5558: the projects the install/update pass migrates are the home's trusted repos that still exist.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { governedProjects, migrateCurrentProject, migrateGoverned } from "../../src/migrations/governed.js";
import { trustState } from "../../src/trust/store.js";

let tmp;
beforeEach(() => { tmp = realpathSync(mkdtempSync(join(tmpdir(), "kj-governed-"))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); });
const store = (text) => writeFileSync(join(tmp, "trusted-repos.json"), text, "utf8");
const entry = { digest: null, at: "2026-12-08T00:00:00.000Z", how: "asked" };

describe("governedProjects", () => {
  it("maps each git common dir to its repo folder, keeps a folder outside git, and drops the gone, the non-path keys and a folder now in a repo", () => {
    const repo = join(tmp, "repo"), plain = join(tmp, "plain"), inRepo = join(repo, "sub");
    execFileSync("git", ["init", "-q", repo]); mkdirSync(plain); mkdirSync(inRepo);
    store(JSON.stringify({ createdAt: "2026-12-08T00:00:00.000Z", [join(repo, ".git")]: entry, [plain]: entry, [inRepo]: entry, [join(tmp, "gone", ".git")]: entry }));
    expect(governedProjects(tmp)).toEqual([repo, plain]);
  });

  it.each([["missing", null], ["corrupt", "{ corrupt"], ["not an object", "null"]])("lists none when the store is %s", (_label, text) => {
    if (text !== null) store(text);
    expect(governedProjects(tmp)).toEqual([]);
  });
});

describe("migrateGoverned", () => {
  it("leaves alone the folder of a trusted repo whose .git is gone: no trust entry names what it is now", async () => {
    vi.stubEnv("KARAJAN_HOME", tmp);
    const reinclude = ".karajan/*\n!.karajan/kj.config.yml\n";
    const [live, stale] = ["live", "stale"].map((name) => { execFileSync("git", ["init", "-q", join(tmp, name)]); writeFileSync(join(tmp, name, ".gitignore"), reinclude, "utf8"); return join(tmp, name); });
    store(JSON.stringify({ createdAt: "2026-12-08T00:00:00.000Z", [join(live, ".git")]: entry, [join(stale, ".git")]: entry }));
    rmSync(join(stale, ".git"), { recursive: true, force: true });
    await migrateGoverned({ write: () => {} });
    expect([readFileSync(join(live, ".gitignore"), "utf8"), readFileSync(join(stale, ".gitignore"), "utf8")]).toEqual([".karajan/*\n", reinclude]);
  });

  it("migrates the work tree a --separate-git-dir named .git was trusted from, never the folder holding that git dir", async () => {
    vi.stubEnv("KARAJAN_HOME", tmp);
    const reinclude = ".karajan/*\n!.karajan/kj.config.yml\n", [work, meta] = [join(tmp, "work"), join(tmp, "meta")];
    mkdirSync(meta); execFileSync("git", ["init", "-q", "--separate-git-dir", join(meta, ".git"), work]);
    for (const dir of [work, meta]) writeFileSync(join(dir, ".gitignore"), reinclude, "utf8");
    await trustState({ projectDir: work, projectConfig: {}, home: tmp }); // keyed <meta>/.git: git, run in <meta>, takes it for its work tree
    await migrateGoverned({ write: () => {} });
    expect([readFileSync(join(work, ".gitignore"), "utf8"), readFileSync(join(meta, ".gitignore"), "utf8")]).toEqual([".karajan/*\n", reinclude]);
  });

  // A git that cannot read the git dir (here, its HEAD) answers there as outside git: the lookup fails, the folder stays git's.
  it.each([["reads", "ref: refs/heads/main\n"], ["cannot read", "not a ref\n"]])("leaves alone the --separate-git-dir a legacy key names when git %s it, and records no key", async (_how, head) => {
    vi.stubEnv("KARAJAN_HOME", tmp);
    const reinclude = ".karajan/*\n!.karajan/kj.config.yml\n", meta = join(tmp, "meta");
    execFileSync("git", ["init", "-q", "--separate-git-dir", meta, join(tmp, "work")]);
    for (const [file, text] of [[".gitignore", reinclude], ["HEAD", head]]) writeFileSync(join(meta, file), text, "utf8");
    store(JSON.stringify({ createdAt: "2026-12-08T00:00:00.000Z", [meta]: entry }));
    await migrateGoverned({ write: () => {} });
    expect([readFileSync(join(meta, ".gitignore"), "utf8"), JSON.parse(readFileSync(join(tmp, "migrations.json"), "utf8")).projects]).toEqual([reinclude, {}]);
  });
});

describe("migrateCurrentProject", () => {
  it("migrates a trusted folder outside git the install pass never saw, under its trust entry's key, and leaves an untrusted one alone", async () => {
    vi.stubEnv("KARAJAN_HOME", tmp);
    const reinclude = ".karajan/*\n!.karajan/kj.config.yml\n", lines = [], lock = join(tmp, "migrations.lock.db");
    const [plain, stray] = ["plain", "stray"].map((name) => { mkdirSync(join(tmp, name)); writeFileSync(join(tmp, name, ".gitignore"), reinclude, "utf8"); return join(tmp, name); });
    store(JSON.stringify({ createdAt: "2026-12-08T00:00:00.000Z", [plain]: entry }));
    for (const cwd of [stray, plain]) await migrateCurrentProject({ cwd, write: (line) => lines.push(line) });
    expect([readFileSync(join(plain, ".gitignore"), "utf8"), readFileSync(join(stray, ".gitignore"), "utf8")]).toEqual([".karajan/*\n", reinclude]);
    expect(lines).toEqual([expect.stringContaining(join(plain, ".gitignore"))]);
    expect(Object.keys(JSON.parse(readFileSync(join(tmp, "migrations.json"), "utf8")).projects)).toEqual([plain]);
    rmSync(lock); // the pass took it; with nothing pending under the same key, the next command does not
    await migrateCurrentProject({ cwd: plain, write: (line) => lines.push(line) });
    expect([lines.length, existsSync(lock)]).toEqual([1, false]);
  });

  it("leaves a trusted --separate-git-dir repo, whose key names no work tree, to the first command run in it", async () => {
    vi.stubEnv("KARAJAN_HOME", tmp);
    const [work, meta, write] = [join(tmp, "work"), join(tmp, "meta"), () => {}];
    const projects = () => JSON.parse(readFileSync(join(tmp, "migrations.json"), "utf8")).projects;
    execFileSync("git", ["init", "-q", "-b", "main", "--separate-git-dir", meta, work]);
    writeFileSync(join(work, ".gitignore"), ".karajan/*\n!.karajan/kj.config.yml\n", "utf8");
    store(JSON.stringify({ createdAt: "2026-12-08T00:00:00.000Z", [meta]: entry }));
    await migrateGoverned({ write });
    expect(projects()).toEqual({});
    await migrateCurrentProject({ cwd: work, write });
    expect([readFileSync(join(work, ".gitignore"), "utf8"), Object.keys(projects())]).toEqual([".karajan/*\n", [meta]]);
  });
});
