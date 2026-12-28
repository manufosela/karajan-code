// HU-6127: a retry that only renames values in committed tests is recorded without a red.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, exitBefore;
const FIRST = "tests/first.test.js", SECOND = "tests/second.test.js", SOURCE = "src/app.js";
const CONTRACT = ".karajan/harness/test-contract/HU-7.json", FINDINGS = ".karajan/findings.md";
const FIRST_BASE = [
  'import { expect, it } from "vitest";',
  'import { formatLabel } from "../src/app.js";',
  "",
  'it("formats the primary label", () => {',
  '  expect(formatLabel("alpha")).toBe("MARKER_OLD");',
  '  expect(formatLabel("beta")).toBe("MARKER_KEEP");',
  "});",
  "",
  'it("formats the fallback label", () => {',
  '  expect(formatLabel("gamma")).toBe("MARKER_OLD");',
  "});",
  "",
].join("\n");
const SECOND_BASE = [
  'import { expect, it } from "vitest";',
  'import { parseLabel } from "../src/app.js";',
  "",
  'it("parses a known label", () => {',
  '  expect(parseLabel("alpha")).toBe(1);',
  "});",
  "",
  'it("parses a second label", () => {',
  '  expect(parseLabel("beta")).toBe(2);',
  "});",
  "",
].join("\n");

const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path, root = repo) => readFileSync(join(root, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const contract = (files) => put(CONTRACT, JSON.stringify({ card: "HU-7", files: files.map(([path, text]) => ({ path, sha256: sha(text) })), red: "unverified" }));
const run = (writes, note = "Rename MARKER_OLD to MARKER_NEW\n", flags = {}) => {
  put(FINDINGS, note);
  const observations = [];
  const deps = {
    resolveCardContext: async () => ({ huId: "HU-7", title: "retry", acceptanceTests: [{ content: "Then red" }] }),
    assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(),
    createAgent: () => ({ runTask: async () => { for (const [path, text] of writes) text === null ? rmSync(join(repo, path)) : put(path, text); return { ok: true, provider: "agy" }; } }),
    runTestFiles: ({ args, cwd }) => {
      const files = args.filter((arg) => arg.endsWith(".test.js"));
      observations.push({ cwd, source: read(SOURCE, cwd), files });
      const results = files.map((path) => {
        const text = read(path, cwd);
        const failed = text.includes("MARKER_FAIL");
        const off = [["MARKER_SKIP", "skipped"], ["MARKER_TODO", "todo"], ["MARKER_PENDING", "pending"]].find(([marker]) => text.includes(marker))?.[1];
        const assertions = [{ status: failed ? "failed" : "passed", failureMessages: failed ? ["AssertionError: red"] : [] }];
        if (off) assertions.push({ status: off, failureMessages: [] });
        return { name: join(cwd, path), status: failed ? "failed" : "passed", assertionResults: assertions };
      });
      writeFileSync(args.find((arg) => arg.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: results }));
      return { exitCode: results.some((result) => result.status === "failed") ? 1 : 0, output: "" };
    },
  };
  return testAuthorCommand({ config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } }, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, flags: { card: "HU-7", retry: true, taskFile: join(repo, FINDINGS), ...flags }, deps }).then((result) => ({ result, observations }));
};

beforeEach(() => {
  [exitBefore, process.exitCode] = [process.exitCode, undefined];
  repo = mkdtempSync(join(tmpdir(), "kj-retry-same-behaviour-"));
  put(".gitignore", ".karajan/\nnode_modules/\n");
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(SOURCE, "// MARKER_BASE\n");
  put(FIRST, FIRST_BASE);
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "work");
  contract([[FIRST, FIRST_BASE]]);
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); });

it("records a passing pure value rename in a committed contract test with red green", async () => {
  const renamed = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_NEW");
  const { result } = await run([[FIRST, renamed]], "Rename MARKER_OLD to MARKER_NEW in tests/first.test.js\n");
  expect(result).toMatchObject({ ok: true, red: "green" });
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "green", files: [{ path: FIRST, sha256: sha(renamed) }] });
});

it("asks red only of the file with a new failing case when another file only renames a value", async () => {
  put(SECOND, SECOND_BASE); git("add", SECOND); git("commit", "-qm", "second"); git("branch", "-f", "main", "HEAD");
  contract([[FIRST, FIRST_BASE], [SECOND, SECOND_BASE]]);
  const renamed = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_NEW");
  const failing = `${SECOND_BASE}it("rejects an empty label", () => {\n  expect(parseLabel("")).toBe("MARKER_FAIL");\n});\n`;
  const { result, observations } = await run([[FIRST, renamed], [SECOND, failing]], "Rename MARKER_OLD to MARKER_NEW and add failing case\n");
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(observations).toHaveLength(1);
  expect(observations[0].files).toEqual([SECOND]);
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "verified", files: expect.arrayContaining([{ path: FIRST, sha256: sha(renamed) }, { path: SECOND, sha256: sha(failing) }]) });
  expect(JSON.parse(read(CONTRACT)).files).toHaveLength(2);
});

it("refuses a rename that also drops an expect line, naming the missing line and keeping the contract", async () => {
  const before = read(CONTRACT);
  const dropped = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_NEW").replace('  expect(formatLabel("beta")).toBe("MARKER_KEEP");\n', "");
  const { result } = await run([[FIRST, dropped]]);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining('expect(formatLabel("beta")).toBe("MARKER_KEEP")') });
  expect(read(CONTRACT)).toBe(before);
});

it("refuses a rename that also drops a whole case, naming what is missing and keeping the contract", async () => {
  const before = read(CONTRACT);
  const dropped = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_NEW").split('\nit("formats the fallback label"')[0] + "\n";
  const { result } = await run([[FIRST, dropped]]);
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/formats the fallback label|expect\(formatLabel\("gamma"\)\)/);
  expect(read(CONTRACT)).toBe(before);
});

it("refuses with already pass when the note asks for new behaviour and the added case passes", async () => {
  const before = read(CONTRACT);
  const added = `${FIRST_BASE}it("handles extra input", () => {\n  expect(formatLabel("delta")).toBe("MARKER_EXTRA");\n});\n`;
  const { result } = await run([[FIRST, added]], "Add a test case for new behaviour handling delta\n");
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("already pass") });
  expect(read(CONTRACT)).toBe(before);
});

it("verifies red as today when a renamed file fails after the change", async () => {
  const renamedFail = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_FAIL_VALUE");
  const { result, observations } = await run([[FIRST, renamedFail]], "Rename MARKER_OLD to MARKER_FAIL_VALUE\n");
  expect(result).toMatchObject({ ok: true, red: "verified" });
  expect(observations).toHaveLength(1);
  expect(observations[0].files).toEqual([FIRST]);
  expect(JSON.parse(read(CONTRACT))).toMatchObject({ red: "verified", files: [{ path: FIRST, sha256: sha(renamedFail) }] });
});

it("refuses as today when a value is renamed in one place and kept in another", async () => {
  const before = read(CONTRACT);
  const partial = FIRST_BASE.replace("MARKER_OLD", "MARKER_NEW");
  const { result } = await run([[FIRST, partial]]);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("already pass") });
  expect(result.error).toContain(FIRST);
  expect(read(CONTRACT)).toBe(before);
});

it("refuses with already pass when a retry with --retire deletes a committed test and only renames a value", async () => {
  put(SECOND, SECOND_BASE); git("add", SECOND); git("commit", "-qm", "second"); git("branch", "-f", "main", "HEAD");
  const before = read(CONTRACT);
  const { result } = await run([[SECOND, null], [FIRST, FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_NEW")]], "Retire second and rename MARKER_OLD to MARKER_NEW\n", { retire: [SECOND] });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("already pass") });
  expect(read(CONTRACT)).toBe(before);
});

it("refuses a value rename when every test passes except one reported as skipped, keeping the contract", async () => {
  const before = read(CONTRACT);
  const skipped = FIRST_BASE.replaceAll("MARKER_OLD", "MARKER_SKIP");
  const { result } = await run([[FIRST, skipped]], "Rename MARKER_OLD to MARKER_SKIP\n");
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/\bnot\b[\s\w]*\brun\b|\bno test ran\b/i);
  expect(result.error).toContain(FIRST);
  expect(read(CONTRACT)).toBe(before);
});

it.each([
  ["todo", "MARKER_TODO"],
  ["pending", "MARKER_PENDING"],
])("refuses a value rename when every test passes except one reported as %s, keeping the contract", async (_status, marker) => {
  const before = read(CONTRACT);
  const switchedOff = FIRST_BASE.replaceAll("MARKER_OLD", marker);
  const { result } = await run([[FIRST, switchedOff]], `Rename MARKER_OLD to ${marker}\n`);
  expect(result.ok).toBe(false);
  expect(result.error).toMatch(/\bnot\b[\s\w]*\brun\b|\bno test ran\b/i);
  expect(result.error).toContain(FIRST);
  expect(read(CONTRACT)).toBe(before);
});
