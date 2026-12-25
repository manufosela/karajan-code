// HU-6113: a small data file the base branch marks linguist-generated stays whole in the
// reviewer prompt, with a note telling the reviewer not to judge its wording, figures or
// formatting — only its path, metadata, secrets and personal data.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generatedForPrompt } from "../../src/review/linguist-generated.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";

const config = { roles: { reviewer: { provider: "codex" } } };
const approval = JSON.stringify({ approved: true, blocking_issues: [], non_blocking_suggestions: [], summary: "ok", confidence: 0.9 });

const fileDiff = (file, lines) => [
  `diff --git a/${file} b/${file}`,
  "--- /dev/null",
  `+++ b/${file}`,
  `@@ -0,0 +1,${lines.length} @@`,
  ...lines.map((l) => `+${l}`),
].join("\n");

const sizedDiff = (file, size, marker) => {
  const lines = [`MARKER_${marker}`];
  for (let i = 0; lines.join("\n").length + 45 < size; i += 1) lines.push(`line ${i} ${"x".repeat(40)}`);
  return fileDiff(file, lines);
};

/** Lines in `prompt` not present (by multiset count) in `baseline`. */
function addedText(prompt, baseline) {
  const counts = new Map();
  for (const line of baseline.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  return prompt
    .split("\n")
    .filter((line) => {
      const n = counts.get(line) ?? 0;
      if (n > 0) { counts.set(line, n - 1); return false; }
      return true;
    })
    .join("\n");
}

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });

const hasSource = (() => {
  try {
    execFileSync("git", ["check-attr", "--source", "HEAD", "text", "--", "package.json"], { stdio: "ignore" });
    return true;
  } catch { return false; }
})();

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-osr-gen-note-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

async function capturePrompts(diff, generated) {
  const prompts = [];
  const agent = { reviewTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); return { ok: true, output: approval }; }) };
  const opts = {
    diff,
    config,
    projectDir: dir,
    hostAgent: "claude",
    createAgentFn: () => agent,
    detectAgents: async () => [{ name: "codex", available: true }],
  };
  if (generated !== undefined) opts.generated = generated;
  await runOneShotReview(opts);
  return prompts;
}

describe("captured/generated data note in reviewer prompt (HU-6113)", () => {
  it("keeps a small marked data file whole and names it in a note about secrets and personal data", async () => {
    const diff = [
      fileDiff("data/watch/page.txt", ["MARKER_WATCH_BODY", "two words for one thing", "99 + 1 = 42"]),
      fileDiff("src/app.js", ["const MARKER_APP = 1;"]),
    ].join("\n");
    const [baseline] = await capturePrompts(diff, []);
    const [prompt] = await capturePrompts(diff, ["data/watch/page.txt"]);
    const note = addedText(prompt, baseline);

    expect(prompt).toContain("+MARKER_WATCH_BODY");
    expect(prompt).toContain("+const MARKER_APP = 1;");
    expect(note).toContain("data/watch/page.txt");
    expect(note).toMatch(/secrets/i);
    expect(note).toMatch(/personal data/i);
    expect(note).not.toContain("src/app.js");
  });

  it("adds no note for a marked file summarized to one line (>200 changed lines)", async () => {
    const bigLines = Array.from({ length: 205 }, (_, i) => `MARKER_BIG_${i}`);
    const diff = fileDiff("data/watch/big.txt", bigLines);
    const [prompt] = await capturePrompts(diff, ["data/watch/big.txt"]);

    expect(prompt).toContain("data/watch/big.txt: generated file, +205 -0 lines, contents left out of this prompt");
    expect(prompt).not.toContain("+MARKER_BIG_0");
    expect(prompt).not.toMatch(/personal data/i);

    const mixedDiff = [diff, fileDiff("data/watch/small.txt", ["MARKER_SMALL_BODY"])].join("\n");
    const [onlyBig] = await capturePrompts(mixedDiff, ["data/watch/big.txt"]);
    const [both] = await capturePrompts(mixedDiff, ["data/watch/big.txt", "data/watch/small.txt"]);
    const note = addedText(both, onlyBig);

    expect(note).toContain("data/watch/small.txt");
    expect(note).toMatch(/secrets/i);
    expect(note).toMatch(/personal data/i);
    expect(note).not.toContain("data/watch/big.txt");
  });

  it("never names a file not in generated in the note, including a small lockfile", async () => {
    const diff = [
      fileDiff("data/watch/page.txt", ["MARKER_WATCH_BODY"]),
      fileDiff("uv.lock", ["MARKER_LOCK_BUMP", "version = \"1.2.3\""]),
      fileDiff("src/app.js", ["const MARKER_APP = 1;"]),
    ].join("\n");
    const [baseline] = await capturePrompts(diff, []);
    const [prompt] = await capturePrompts(diff, ["data/watch/page.txt"]);
    const note = addedText(prompt, baseline);

    expect(prompt).toContain("+MARKER_LOCK_BUMP");
    expect(note).toContain("data/watch/page.txt");
    expect(note).not.toContain("uv.lock");
    expect(note).not.toContain("src/app.js");
  });

  it("adds no note for a marked path that does not appear in the diff", async () => {
    const diff = fileDiff("src/app.js", ["const MARKER_APP = 1;"]);
    const [baseline] = await capturePrompts(diff, []);
    const [prompt] = await capturePrompts(diff, ["data/watch/absent.txt"]);

    expect(prompt).toBe(baseline);
  });

  it("with generated empty, produces a prompt byte-for-byte identical to omitting the option", async () => {
    const diff = [
      fileDiff("uv.lock", ["MARKER_LOCK_BUMP"]),
      fileDiff("src/app.js", ["const MARKER_APP = 1;"]),
    ].join("\n");
    const [withoutOption] = await capturePrompts(diff);
    const [withEmpty] = await capturePrompts(diff, []);

    expect(withEmpty).toBe(withoutOption);
    expect(withEmpty).not.toMatch(/personal data/i);
  });

  it("in a batched diff, each batch's prompt names only the marked files that batch shows", async () => {
    const diff = [
      sizedDiff("src/small.js", 500, "SMALL"),
      sizedDiff("data/watch/one.txt", 6200, "ONE"),
      sizedDiff("data/watch/two.txt", 6800, "TWO"),
      sizedDiff("src/big.js", 7400, "BIG"),
    ].join("\n");
    const baseline = await capturePrompts(diff, []);
    const prompts = await capturePrompts(diff, ["data/watch/one.txt", "data/watch/two.txt"]);

    expect(prompts).toHaveLength(3);
    expect(baseline).toHaveLength(3);

    const note0 = addedText(prompts[0], baseline[0]);
    expect(note0).toContain("data/watch/one.txt");
    expect(note0).toMatch(/secrets/i);
    expect(note0).toMatch(/personal data/i);
    expect(note0).not.toContain("data/watch/two.txt");
    expect(note0).not.toContain("src/small.js");

    const note1 = addedText(prompts[1], baseline[1]);
    expect(note1).toContain("data/watch/two.txt");
    expect(note1).toMatch(/secrets/i);
    expect(note1).toMatch(/personal data/i);
    expect(note1).not.toContain("data/watch/one.txt");
    expect(note1).not.toContain("src/big.js");

    expect(prompts[2]).toBe(baseline[2]);
    expect(prompts[2]).not.toMatch(/personal data/i);
  });

  it.runIf(hasSource)("says nothing of files marked only in the diff itself, or marked code and AI rules", async () => {
    git(dir, "init", "-q");
    fs.writeFileSync(path.join(dir, ".gitattributes"), "data/watch/** linguist-generated=true\n*.js linguist-generated=true\nAGENTS.md linguist-generated=true\n");
    git(dir, "add", ".gitattributes");
    git(dir, "commit", "-q", "--no-verify", "-m", "base");
    git(dir, "branch", "base");
    fs.writeFileSync(path.join(dir, ".gitattributes"), "data/watch/** linguist-generated=true\n*.js linguist-generated=true\nAGENTS.md linguist-generated=true\ndata/diff-only/** linguist-generated=true\n");
    git(dir, "add", ".gitattributes");

    const files = ["data/watch/page.txt", "data/diff-only/page.txt", "src/app.js", "AGENTS.md"];
    const diff = [
      fileDiff("data/watch/page.txt", ["MARKER_WATCH"]),
      fileDiff("data/diff-only/page.txt", ["MARKER_DIFF_ONLY"]),
      fileDiff("src/app.js", ["const MARKER_CODE = 1;"]),
      fileDiff("AGENTS.md", ["# MARKER_RULES"]),
    ].join("\n");

    const [baseline] = await capturePrompts(diff, []);
    const generated = generatedForPrompt(files, { cwd: dir, base: "base" });
    const [prompt] = await capturePrompts(diff, generated);
    const note = addedText(prompt, baseline);

    expect(note).toContain("data/watch/page.txt");
    expect(note).toMatch(/secrets/i);
    expect(note).toMatch(/personal data/i);
    expect(note).not.toContain("data/diff-only/page.txt");
    expect(note).not.toContain("src/app.js");
    expect(note).not.toContain("AGENTS.md");
  });
});
