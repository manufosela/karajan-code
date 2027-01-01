import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reviewAnswers } from "../../src/review/thread-review.js";
import { runCommand } from "../../src/utils/process.js";
import { removeFolder } from "../_helpers/remove-folder.js";

let projectDir, fix, head;
const git = async (...args) => {
  const result = await runCommand("git", ["-C", projectDir, ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const write = (path, body) => {
  const target = join(projectDir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
};
const fixed = (id, test, path = "src/app.js") => ({
  thread: { id, path, body: "MARKER_COMMENT" }, side: "coder", answer: { at: 1, commit: fix, test },
});
const review = async (items) => {
  const askReviewer = vi.fn(async () => ({ ok: true, output: JSON.stringify({ threads: items.map(({ thread }) => ({ id: thread.id, stands: false, reason: "MARKER_CONFIRMED" })) }) }));
  const result = await reviewAnswers({ projectDir, cardId: "HU-6351", prHead: head, run: runCommand, askReviewer }, items, async () => false);
  return { prompt: askReviewer.mock.calls[0][0].prompt, askReviewer, result };
};
const occurrences = (text, marker) => text.split(marker).length - 1;

beforeEach(async () => {
  projectDir = mkdtempSync(join(tmpdir(), "kj-thread-evidence-"));
  await git("init", "-q");
  await git("config", "user.name", "MARKER_AUTHOR");
  await git("config", "user.email", "author@example.test");
  write("src/app.js", "MARKER_APP_OLD\n");
  write("tests/a.test.js", "MARKER_TEST_OLD\n");
  write("tests/b.test.js", "MARKER_TEST_B\n");
  write("packages/x/tests/a.test.js", "MARKER_NESTED_TEST\n");
  await git("add", ".");
  await git("commit", "-qm", "initial");
  write("src/app.js", "MARKER_APP_FIXED\n");
  await git("add", "src/app.js");
  await git("commit", "-qm", "fix");
  fix = await git("rev-parse", "HEAD");
  write("tests/a.test.js", "MARKER_TEST_PUSHED_HEAD\n");
  await git("add", "tests/a.test.js");
  await git("commit", "-qm", "test at head");
  head = await git("rev-parse", "HEAD");
  write("tests/a.test.js", "MARKER_TEST_WORKTREE\n");
});
afterEach(() => removeFolder(projectDir));

it("includes the named test at the pushed head when the fix commit did not change it", async () => {
  const { prompt } = await review([fixed("MARKER_THREAD_A", "tests/a.test.js, case MARKER_CASE")]);
  expect(prompt).toContain("MARKER_TEST_PUSHED_HEAD");
  expect(prompt).not.toContain("MARKER_TEST_OLD");
  expect(prompt).not.toContain("MARKER_TEST_WORKTREE");
});

it("includes shared test evidence once and includes both files named by an answer", async () => {
  const { prompt, askReviewer } = await review([
    fixed("MARKER_THREAD_A", "tests/a.test.js, case MARKER_CASE_A"),
    fixed("MARKER_THREAD_B", "tests/a.test.js and tests/b.test.js, case MARKER_CASE_B"),
  ]);
  expect(askReviewer).toHaveBeenCalledOnce();
  expect(occurrences(prompt, "MARKER_TEST_PUSHED_HEAD")).toBe(1);
  expect(occurrences(prompt, "MARKER_TEST_B")).toBe(1);
});

it("includes a test that is also the commented file only once", async () => {
  const { prompt } = await review([fixed("MARKER_THREAD_A", "tests/a.test.js, case MARKER_CASE", "tests/a.test.js")]);
  expect(occurrences(prompt, "MARKER_TEST_PUSHED_HEAD")).toBe(1);
});

it("does not add a shorter path that is a suffix of the named test", async () => {
  const { prompt } = await review([fixed("MARKER_THREAD_A", "packages/x/tests/a.test.js, case MARKER_CASE")]);
  expect(prompt).toContain("MARKER_NESTED_TEST");
  expect(prompt).not.toContain("MARKER_TEST_PUSHED_HEAD");
});

it.each(["the whole suite", "tests/missing.test.js, case MARKER_CASE"])("continues the review and reports missing test evidence for %s", async (test) => {
  const { prompt, askReviewer, result } = await review([fixed("MARKER_THREAD_A", test)]);
  expect(askReviewer).toHaveBeenCalledOnce();
  expect(result.get("MARKER_THREAD_A")).toMatchObject({ stands: false, reason: "MARKER_CONFIRMED" });
  const evidence = prompt.slice(prompt.indexOf("## Thread MARKER_THREAD_A: the coder's answer"));
  expect(evidence).toMatch(/(?:no|not|cannot|could not|unable)[^\n]{0,150}(?:file|path)|(?:file|path)[^\n]{0,150}(?:not found|does not exist|missing)/i);
  expect(evidence).toMatch(/(?:no|not|cannot|could not|unable|missing)[^\n]{0,150}pushed head|pushed head[^\n]{0,150}(?:no|not|cannot|missing)/i);
});

it("does not add test evidence for a dispute", async () => {
  const item = { thread: { id: "MARKER_THREAD_A", path: "src/app.js", body: "MARKER_COMMENT" }, side: "coder", answer: { at: 1, position: "MARKER_DISPUTE mentions tests/a.test.js" } };
  const { prompt, result } = await review([item]);
  expect(result.get("MARKER_THREAD_A")).toMatchObject({ stands: false });
  expect(prompt).not.toContain("MARKER_TEST_PUSHED_HEAD");
  expect(prompt).not.toContain("MARKER_TEST_WORKTREE");
});

const filler = (count) => Array.from({ length: count }, (_, i) => `filler line ${i} ................................................\n`).join("");
const pushFile = async (path, body) => {
  write(path, body);
  await git("add", path);
  await git("commit", "-qm", "add evidence");
  head = await git("rev-parse", "HEAD");
};

it("shows the start and the complete named case beyond the clip, with its line and a cut note", async () => {
  const test = 'it("MARKER_late_case proves the fix", () => { MARKER_CASE_BODY; });';
  await pushFile("tests/long.test.js", `MARKER_FILE_START\n${filler(400)}${test}\n${filler(400)}`);
  const { prompt } = await review([fixed("MARKER_THREAD_LONG", "tests/long.test.js MARKER_late_case proves the fix")]);
  expect(occurrences(prompt, "MARKER_FILE_START")).toBe(1);
  expect(occurrences(prompt, test)).toBe(1);
  expect(prompt).toMatch(/The file "tests\/long\.test\.js"[^\n]*from line \d+/);
  expect(prompt).toMatch(/NOTE FROM KJ:[^\n]*left out/);
});

it("shows both distant named cases from one long test file once each", async () => {
  await pushFile("tests/long.test.js", `MARKER_START\n${filler(400)}it('MARKER_first_distant_case', () => MARKER_BODY_FIRST);\n${filler(400)}it('MARKER_second_distant_case', () => MARKER_BODY_SECOND);\n${filler(400)}`);
  const { prompt } = await review([fixed("MARKER_THREAD_A", "tests/long.test.js MARKER_first_distant_case"), fixed("MARKER_THREAD_B", "tests/long.test.js MARKER_second_distant_case")]);
  expect(occurrences(prompt, "MARKER_BODY_FIRST")).toBe(1);
  expect(occurrences(prompt, "MARKER_BODY_SECOND")).toBe(1);
  expect(occurrences(prompt, "MARKER_START")).toBe(1);
});

it.each([
  ["MARKER_name truncated case", 'it("MARKER_name truncated case with a longer ending", () => MARKER_BODY_VARIANT);'],
  ["MARKER_parameterized case blue works", 'it.each(["blue"])("MARKER_parameterized case %s works", () => MARKER_BODY_VARIANT);'],
  ['MARKER_escaped says "hello" correctly', 'it("MARKER_escaped says \\"hello\\" correctly", () => MARKER_BODY_VARIANT);'],
  ["tests/long.test.js::TestWidget::test_MARKER_pytest_case", "class TestWidget:\n    def test_MARKER_pytest_case(self): MARKER_BODY_VARIANT"],
])("finds the named case when the answer uses %s", async (name, source) => {
  await pushFile("tests/long.test.js", `MARKER_START\n${filler(400)}${source}\n${filler(400)}`);
  const { prompt } = await review([fixed("MARKER_THREAD_VARIANT", `tests/long.test.js ${name}`)]);
  expect(occurrences(prompt, "MARKER_BODY_VARIANT")).toBe(1);
  expect(occurrences(prompt, "MARKER_START")).toBe(1);
});

it("shows only the start of a long file when no word of the named case occurs", async () => {
  await pushFile("tests/long.test.js", `MARKER_START\n${filler(600)}MARKER_END\n`);
  const { prompt } = await review([fixed("MARKER_THREAD_NONE", "tests/long.test.js MARKER_unmatched_case")]);
  expect(occurrences(prompt, "MARKER_START")).toBe(1);
  expect(prompt).not.toContain("MARKER_END");
  expect(prompt.match(/The file "tests\/long\.test\.js"[^\n]*from line \d+/g) ?? []).toHaveLength(0);
});

it.each([[401, null], [null, 401]])("shows the commented line in a dispute with line %s and originalLine %s", async (line, originalLine) => {
  await pushFile("src/long.js", `${filler(400)}MARKER_COMMENTED_LINE\n${filler(400)}`);
  const item = { thread: { id: "MARKER_THREAD_LINE", path: "src/long.js", body: "MARKER_COMMENT", line, originalLine }, side: "coder", answer: { at: 1, position: "MARKER_DISPUTE" } };
  const { prompt } = await review([item]);
  expect(occurrences(prompt, "MARKER_COMMENTED_LINE")).toBe(1);
  expect(prompt).toMatch(/The file "src\/long\.js"[^\n]*from line \d+/);
});

it.each(["src/z.js", "src/café.js"])("shows the commented file section beyond the clipped commit diff for %s", async (path) => {
  write("src/a-large.js", filler(500));
  write(path, "MARKER_DIFF_COMMENTED_FILE\n");
  await git("add", "src/a-large.js", path);
  await git("commit", "-qm", "large fix");
  fix = await git("rev-parse", "HEAD");
  head = fix;
  const { prompt } = await review([fixed("MARKER_THREAD_DIFF", "tests/a.test.js MARKER_CASE", path)]);
  const diff = prompt.slice(prompt.indexOf(`The diff of commit ${fix}`), prompt.indexOf('The file "'));
  expect(diff).toContain("MARKER_DIFF_COMMENTED_FILE");
  expect(occurrences(diff, "MARKER_DIFF_COMMENTED_FILE")).toBe(1);
  expect(diff).toMatch(/from line \d+/);
});

it("shows a short test file whole and once", async () => {
  const body = "MARKER_SHORT_START\nMARKER_SHORT_CASE\nMARKER_SHORT_END\n";
  await pushFile("tests/short.test.js", body);
  const { prompt } = await review([fixed("MARKER_THREAD_SHORT", "tests/short.test.js MARKER_SHORT_CASE")]);
  expect(occurrences(prompt, body)).toBe(1);
  expect(prompt).not.toMatch(/The file "tests\/short\.test\.js"[^\n]*from line \d+/);
});
