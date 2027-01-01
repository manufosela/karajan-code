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
