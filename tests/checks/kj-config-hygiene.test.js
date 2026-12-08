// HU-5559: the edges of the kj yml hygiene checks the doctor-level contract does not reach.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getKjConfigHygieneChecks } from "../../src/checks/kj-config-hygiene.js";

let tmp, projectDir;
const check = (name) => getKjConfigHygieneChecks({ projectDir }).find((c) => c.name === name);
const git = (...args) => execFileSync("git", ["-C", projectDir, ...args], { stdio: "ignore" });
// Each command of a fix, run as the user who pastes it would: through a shell, from a directory that is not the project.
const runFix = (fix) => { for (const [, command] of fix.matchAll(/again: (.*)/g)) execFileSync("sh", ["-c", command], { cwd: tmp }); };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hygiene-hu5559-"));
  projectDir = path.join(tmp, "it's $(touch pwned) repo"); // a path a shell would split or run: every pasted fix must quote it
  fs.mkdirSync(path.join(projectDir, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", path.join(tmp, "home"));
  // A hermetic git: no global or system config and no default excludes file ignores or re-includes the config.
  vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(tmp, "gitconfig")); vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1"); vi.stubEnv("XDG_CONFIG_HOME", tmp);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

const LEAK = "LEAK_HU5559"; // a constant: no literal reads as a hardcoded secret
describe("kj yml hygiene checks (HU-5559)", () => {
  it.each([
    ["a duplicated key", `sonarqube:\n  token: ${LEAK}\n  token: x\n`],
    ["an unknown tag, which the parser's reason echoes", `sonarqube:\n  token: !${LEAK} x\n`],
  ])("fails on a kj yml it cannot parse (%s) without quoting what may hold the secret", async (_case, yml) => {
    fs.writeFileSync(path.join(projectDir, ".karajan", "kj.config.yml"), yml);
    const { ok, detail, fix } = await check("kj-yml-secrets").detect();
    expect([ok, detail.includes(".karajan/kj.config.yml"), `${detail}\n${fix}`.includes(LEAK)]).toEqual([false, true, false]);
  });

  it("passes when no kj yml exists at all", async () => {
    fs.rmSync(path.join(projectDir, ".karajan"), { recursive: true, force: true });
    expect((await check("kj-yml-secrets").detect()).ok).toBe(true);
  });

  it("skips the git check outside a git repository", async () => {
    expect(await check("kj-config-git").detect()).toEqual({ ok: true, severity: "info", detail: "Not a git repository (skipped)" });
  });

  it.each([
    ["a file", /^nothing ignores [^;]*$/, (file) => fs.writeFileSync(file, "coder: claude\n")],
    ["a dangling symlink, which git stages all the same", /^nothing ignores [^;]*$/, (file) => fs.symlinkSync("gone.yml", file)],
    ["a file git tracks too", /^nothing ignores .*; git tracks /, (file) => { fs.writeFileSync(file, "coder: claude\n"); git("add", file); }],
  ])("fails when the config nothing ignores is %s, with the commands that fix it, pasted outside the project", async (_case, detail, make) => {
    git("init", "-q");
    expect((await check("kj-config-git").detect()).ok).toBe(true); // no config yet: nothing a git add could stage
    make(path.join(projectDir, ".karajan", "kj.config.yml"));
    const result = await check("kj-config-git").detect();
    expect([result.ok, result.detail]).toEqual([false, expect.stringMatching(detail)]);
    runFix(result.fix); // git rm --cached untracks the config and leaves it on disk
    expect([(await check("kj-config-git").detect()).ok, Boolean(fs.lstatSync(path.join(projectDir, ".karajan", "kj.config.yml"), { throwIfNoEntry: false }))]).toEqual([true, true]);
  });

  it.each([
    ["an earlier rule also ignores it", ".gitignore", ".karajan/*\n!.karajan/kj.config.yml\n", ".gitignore", "/.karajan/kj.config.yml"],
    ["the negation is the only rule matching it", ".gitignore", "!.karajan/kj.config.yml\n", ".gitignore", "/.karajan/kj.config.yml"],
    ["the negation is in .karajan/.gitignore", ".karajan/.gitignore", "!kj.config.yml\n", ".karajan/.gitignore", "/kj.config.yml"],
    // $XDG_CONFIG_HOME/git/ignore is core.excludesFile's default: shared by every repo, the fix leaves it as it is.
    ["the negation is in the global excludes file", "../git/ignore", "!kj.config.yml\n", ".gitignore", "/.karajan/kj.config.yml"],
    ["the .gitignore links to that file: git skips the link, the fix replaces it", "../git/ignore", "!kj.config.yml\n", ".gitignore", "/.karajan/kj.config.yml", "../git/ignore"],
  ])("fixes a re-include of a present config when %s: pasting the quoted fix appends the rule that wins and runs nothing else", async (_case, rel, ignore, fixedRel, rule, link) => {
    const [negation, fixed, read] = [path.join(projectDir, rel), path.join(projectDir, fixedRel), (file) => fs.readFileSync(file, "utf8")];
    fs.writeFileSync(path.join(projectDir, ".karajan", "kj.config.yml"), "coder: claude\n");
    git("init", "-q");
    fs.mkdirSync(path.dirname(negation), { recursive: true }); fs.writeFileSync(negation, ignore); if (link) fs.symlinkSync(link, fixed);
    const result = await check("kj-config-git").detect();
    expect([result.ok, result.detail, /git skips .*, a symlink/.test(result.fix)]).toEqual([false, expect.stringMatching(/re-includes/), Boolean(link)]);
    runFix(result.fix);
    const appended = `${rel === fixedRel ? ignore : ""}\n${rule}\n`;
    expect([read(negation), read(fixed), fs.existsSync(path.join(tmp, "pwned"))]).toEqual([rel === fixedRel ? appended : ignore, appended, false]);
    expect((await check("kj-config-git").detect()).ok).toBe(true);
  });

  it.each([
    ["git cannot answer", /git ls-files failed/, () => fs.writeFileSync(path.join(projectDir, ".git", "index"), "corrupt")],
    ["lstat cannot tell whether the config exists", /cannot stat .*EACCES/, () => vi.spyOn(fs, "lstatSync").mockImplementationOnce(() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); })],
  ])("fails when %s, rather than taking the silence for a config kept out", async (_case, detail, breakIt) => {
    git("init", "-q");
    breakIt();
    expect(await check("kj-config-git").detect()).toMatchObject({ ok: false, detail: expect.stringMatching(detail) });
  });
});
