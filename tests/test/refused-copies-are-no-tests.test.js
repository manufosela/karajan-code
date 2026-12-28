import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as refused from "../../src/test/refused-run.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { codeCommand } from "../../src/commands/code.js";
import { huCommand } from "../../src/commands/hu.js";

const linkExists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const runner = resolve("node_modules/vitest/vitest.mjs");
const folder = ".karajan/harness/refused-tests/HU-6264";
let repo, logger;
const put = (path, data) => { const dest = join(repo, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, data); };
const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd: repo, encoding: "utf8" });
const log = () => [...logger.warn.mock.calls, ...logger.log.mock.calls, ...logger.info.mock.calls].flat().join("\n");
const keepRound = (files) => {
  const base = git("rev-parse", "HEAD").trim();
  const found = { base, ...refused.stateOf(repo, base) };
  for (const [path, content] of files) put(path, content);
  refused.putBackRefused({ projectDir: repo, found, cardId: "HU-6264", logger });
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-refused-names-"));
  logger = { warn: vi.fn(), log: vi.fn(), info: vi.fn() };
  git("init", "-q");
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("package.json", '{"type":"module"}\n');
  git("add", "."); git("commit", "-qm", "initial");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it("keeps bytes, mode and links under their real suffixed names and names them in the warning", () => {
  const base = git("rev-parse", "HEAD").trim();
  const found = { base, ...refused.stateOf(repo, base) };
  put("tests/add.test.js", "MARKER_CONTENT\n");
  chmodSync(join(repo, "tests/add.test.js"), 0o755);
  symlinkSync("add.test.js", join(repo, "tests/link.test.js"));
  refused.putBackRefused({ projectDir: repo, found, cardId: "HU-6264", logger });
  const copy = join(repo, folder, "tests/add.test.js.refused");
  const link = join(repo, folder, "tests/link.test.js.refused");
  expect(existsSync(copy)).toBe(true);
  expect(readFileSync(copy, "utf8")).toBe("MARKER_CONTENT\n");
  expect(lstatSync(copy).mode & 0o777).toBe(0o755);
  expect(linkExists(link)).toBe(true);
  expect([lstatSync(link).isSymbolicLink(), readlinkSync(link)]).toEqual([true, "add.test.js"]);
  expect(existsSync(join(repo, folder, "tests/add.test.js"))).toBe(false);
  expect(log()).toContain(folder);
  expect(log()).toContain("tests/add.test.js.refused");
});

it.each([
  ["add.test.js", /\.(test|spec)\.[cm]?[jt]sx?$/],
  ["add.spec.tsx", /\.(test|spec)\.[cm]?[jt]sx?$/],
  ["test_add.py", /^(test_.*|.*_test)\.py$/],
  ["AddTest.php", /Test\.php$/],
  ["add_spec.rb", /_spec\.rb$/],
  ["add_test.go", /_test\.go$/],
  ["add_test.dart", /_test\.dart$/],
  ["AddTests.cs", /Tests\.cs$/],
])("keeps %s outside its runner's filename pattern", (name, pattern) => {
  keepRound([[`tests/${name}`, "MARKER_CONTENT\n"]]);
  const kept = `${name}.refused`;
  expect(existsSync(join(repo, folder, "tests", kept))).toBe(true);
  expect(kept).not.toMatch(pattern);
});

it("runs only the project's own test with the real vitest runner", () => {
  put("tests/good.test.js", 'import { it, expect } from "vitest"; it("MARKER_PASS", () => expect(1).toBe(1));\n');
  git("add", "tests/good.test.js"); git("commit", "-qm", "test");
  keepRound([["tests/bad.test.js", 'import "./MARKER_MISSING.js";\n']]);
  symlinkSync(resolve("node_modules"), join(repo, "node_modules"), "dir");
  const result = spawnSync(process.execPath, [runner, "run", "--reporter=verbose"], { cwd: repo, encoding: "utf8", timeout: 30000 });
  expect(result.status).toBe(0);
  expect(result.stdout + result.stderr).toContain("MARKER_PASS");
  expect(result.stdout + result.stderr).not.toContain("bad.test.js");
});

it("migrates old files and links once without following links or overwriting collisions", () => {
  put(`${folder}/tests/add.test.js`, "MARKER_OLD\n");
  put(`${folder}/tests/taken.test.js`, "MARKER_OLD_TAKEN\n");
  put(`${folder}/tests/taken.test.js.refused`, "MARKER_NEW_TAKEN\n");
  put("outside.test.js", "MARKER_OUTSIDE\n");
  symlinkSync(join(repo, "outside.test.js"), join(repo, folder, "tests/link.test.js"));
  expect(typeof refused.renameOldRefused).toBe("function");
  refused.renameOldRefused(repo, logger);
  expect(existsSync(join(repo, folder, "tests/add.test.js.refused"))).toBe(true);
  expect(readFileSync(join(repo, folder, "tests/add.test.js.refused"), "utf8")).toBe("MARKER_OLD\n");
  expect(existsSync(join(repo, folder, "tests/add.test.js"))).toBe(false);
  expect(linkExists(join(repo, folder, "tests/link.test.js.refused"))).toBe(true);
  expect(lstatSync(join(repo, folder, "tests/link.test.js.refused")).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(repo, "outside.test.js"), "utf8")).toBe("MARKER_OUTSIDE\n");
  expect(readFileSync(join(repo, folder, "tests/taken.test.js"), "utf8")).toBe("MARKER_OLD_TAKEN\n");
  expect(existsSync(join(repo, folder, "tests/taken.test.js.refused"))).toBe(true);
  expect(readFileSync(join(repo, folder, "tests/taken.test.js.refused"), "utf8")).toBe("MARKER_NEW_TAKEN\n");
  expect(log()).toMatch(/2/);
  expect(log()).toContain("taken.test.js");
  rmSync(join(repo, folder, "tests/taken.test.js"));
  logger.warn.mockClear(); logger.log.mockClear(); logger.info.mockClear();
  refused.renameOldRefused(repo, logger);
  expect(log()).toBe("");
});

it("accepts a project with no refused copies", () => {
  expect(typeof refused.renameOldRefused).toBe("function");
  expect(() => refused.renameOldRefused(repo, logger)).not.toThrow();
  expect(log()).toBe("");
});

it.each([".karajan", ".karajan/harness", ".karajan/harness/refused-tests"])("does not migrate through a linked %s", (linked) => {
  const outside = mkdtempSync(join(tmpdir(), "kj-refused-outside-"));
  try {
    const tail = folder.slice(linked.length + 1);
    const old = join(outside, tail, "tests/add.test.js");
    mkdirSync(dirname(old), { recursive: true });
    writeFileSync(old, "MARKER_OUTSIDE_COPY\n");
    mkdirSync(dirname(join(repo, linked)), { recursive: true });
    symlinkSync(outside, join(repo, linked), "dir");
    expect(() => refused.renameOldRefused(repo, logger)).not.toThrow();
    expect(existsSync(old)).toBe(true);
    expect(readFileSync(old, "utf8")).toBe("MARKER_OUTSIDE_COPY\n");
    expect(existsSync(`${old}.refused`)).toBe(false);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

it("warns only about copies actually kept when a committed test was deleted", () => {
  put("tests/deleted.test.js", "MARKER_COMMITTED\n");
  git("add", "tests/deleted.test.js"); git("commit", "-qm", "committed test");
  const base = git("rev-parse", "HEAD").trim();
  const found = { base, ...refused.stateOf(repo, base) };
  rmSync(join(repo, "tests/deleted.test.js"));
  put("tests/written.test.js", "MARKER_WRITTEN\n");
  refused.putBackRefused({ projectDir: repo, found, cardId: "HU-6264", logger });
  expect(readFileSync(join(repo, folder, "tests/written.test.js.refused"), "utf8")).toBe("MARKER_WRITTEN\n");
  expect(existsSync(join(repo, folder, "tests/deleted.test.js.refused"))).toBe(false);
  expect(log()).toContain("tests/written.test.js.refused");
  expect(log()).not.toContain("tests/deleted.test.js.refused");
});

it.each(["test", "code", "move"])("migrates an older copy when kj %s starts", async (command) => {
  const old = ".karajan/harness/refused-tests/HU-0002/tests/add.test.js";
  put(old, "MARKER_OLD_COPY\n");
  const config = { projectDir: repo, coder: "claude" };
  const run = {
    test: () => testAuthorCommand({ config, logger, flags: { card: "HU-6264" }, deps: { resolveCardContext: async () => ({ huId: "HU-6264", acceptanceTests: [] }) } }),
    code: () => codeCommand({ config, logger, flags: { card: "HU-6264" } }),
    move: () => huCommand({ config, action: "move", args: ["HU-6264", "running"], deps: { boardConfig: async () => ({ backend: "local" }) } }),
  };
  try { await run[command](); } catch { /* a command may refuse after its migration */ }
  expect(existsSync(join(repo, old))).toBe(false);
  expect(existsSync(join(repo, `${old}.refused`))).toBe(true);
  expect(readFileSync(join(repo, `${old}.refused`), "utf8")).toBe("MARKER_OLD_COPY\n");
});
