import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ALREADY_FIXED_RULE, alreadyFixedIn, fixedAnswers } from "../../src/hu/already-fixed.js";
import { askCrossReviewer } from "../../src/review/one-shot-review.js";

let projectDir, ctx;
beforeEach(() => { projectDir = mkdtempSync(join(tmpdir(), "kj-thread-answers-")); ctx = { projectDir, cardId: "HU-6351" }; });
afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

it("describes and parses multiple fixed answers after prose", () => {
  const answers = [{ finding: "MARKER_THREAD_1", commit: "MARKER_COMMIT", test: "MARKER_TEST" }, { finding: "MARKER_THREAD_2", commit: "", test: "MARKER_CASE" }];
  expect(ALREADY_FIXED_RULE).toMatch(/alreadyFixed[\s\S]*finding[\s\S]*commit[\s\S]*test/);
  expect(alreadyFixedIn(`MARKER_PROSE ${JSON.stringify({ alreadyFixed: answers })}`)).toEqual(answers);
  expect(alreadyFixedIn("MARKER_NO_ANSWER")).toBeNull();
  expect(fixedAnswers({ ...ctx, output: "MARKER_NO_ANSWER", handed: [], base: "main" })).toBeNull();
});

it("asks the cross reviewer once without requiring or storing a diff verdict", async () => {
  const reviewTask = vi.fn(async () => ({ ok: true, output: "MARKER_REVIEW_ANSWER" }));
  const recordActive = vi.fn();
  const answer = await askCrossReviewer({ prompt: "MARKER_QUESTION", projectDir, hostAgent: "claude", config: { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" } } }, createAgentFn: () => ({ reviewTask }), recordActive });
  expect(answer).toBe("MARKER_REVIEW_ANSWER");
  expect(reviewTask).toHaveBeenCalledOnce();
  expect(reviewTask.mock.calls[0][0].prompt).toBe("MARKER_QUESTION");
  expect(recordActive).toHaveBeenCalledWith(expect.objectContaining({ role: "reviewer", acting: "codex" }));
});
