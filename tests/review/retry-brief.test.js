// HU-5832: the retry brief reads the PR's open findings as written, and reports a failed read instead of hiding it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { prFindings, retryBrief } from "../../src/review/retry-brief.js";
import { saveVerdict } from "../../src/review/verdict-store.js";

const thread = (over) => ({ isResolved: false, isOutdated: false, path: "a.js", line: 3, author: "codex", body: "fix it\nmore", url: "https://x/pr/1#r1", ...over });
const fakeGh = ({ pr = { number: 1, author: { login: "me" } }, threads = [], fail = null }) => async (_cmd, args) => {
  if (fail) return { exitCode: 1, stderr: fail, stdout: "" };
  if (args[0] === "pr") return pr ? { exitCode: 0, stdout: JSON.stringify(pr) } : { exitCode: 1, stderr: "no pull requests found for branch" };
  return { exitCode: 0, stdout: threads.map((t) => JSON.stringify(t)).join("\n") };
};

describe("prFindings", () => {
  it("keeps only open, current threads of others, with file, line, body and link", async () => {
    const run = fakeGh({ threads: [thread({}), thread({ isResolved: true, body: "RESOLVED" }), thread({ isOutdated: true, body: "OUTDATED" }), thread({ author: "me", body: "OWN" })] });
    const res = await prFindings({ projectDir: ".", run });
    expect(res.count).toBe(1);
    expect(res.section).toContain("a.js:3 (codex, https://x/pr/1#r1)");
    expect(res.section).toContain("  more");
    expect(res.section).not.toMatch(/RESOLVED|OUTDATED|OWN/);
  });

  it("is empty without a PR and reports a failed read", async () => {
    expect(await prFindings({ projectDir: ".", run: fakeGh({ pr: null }) })).toMatchObject({ count: 0, error: null });
    expect((await prFindings({ projectDir: ".", run: fakeGh({ fail: "auth required" }) })).error).toBe("auth required");
  });
});

describe("retryBrief", () => {
  const logger = { warn: () => {} };
  it("names the failed GitHub read when there is nothing else to retry from", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-retry-brief-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const run = async (cmd, args) => (cmd === "git" ? { exitCode: 0, stdout: "" } : fakeGh({ fail: "boom" })(cmd, args));
    await expect(retryBrief({ projectDir: dir, logger, run })).rejects.toThrow(/needs the review that rejected.*boom/);
  });

  it("retries from the recorded rejection when the PR read fails, and warns of the failed read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-retry-brief-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const diff = "diff --git a/a.js b/a.js\n+export const a = 1;\n";
    await saveVerdict(dir, diff, { verdict: "rejected", reviewer: "codex", issues: [{ id: "R-1", severity: "high", file: "a.js", line: 1, description: "MARKER_RECORDED guard a" }] });
    const warn = vi.fn();
    const run = async (cmd, args) => (cmd === "git" ? { exitCode: 0, stdout: diff } : fakeGh({ fail: "auth required" })(cmd, args));
    const brief = await retryBrief({ projectDir: dir, logger: { warn }, run });
    expect(brief.review.section).toContain("MARKER_RECORDED guard a");
    expect(brief.pr.error).toBe("auth required");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auth required"));
  });
});
