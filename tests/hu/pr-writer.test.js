import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CODER_INHERITED_ROLES, resolveRole } from "../../src/config/role-resolver.js";
import {
  PR_WRITER_INSTRUCTIONS,
  PR_WRITER_ROLE,
  prProblems,
  prPrompt,
  readPrText,
  writePrText,
} from "../../src/hu/pr-writer.js";

const TEMPLATE_PATH = new URL("../../templates/roles/pr-writer.md", import.meta.url);
const sampleCard = (overrides = {}) => ({
  id: "HU-5937",
  title: "MARKER_CARD_TITLE",
  criteria: ["Given MARKER_GIVEN, when MARKER_WHEN, then MARKER_THEN"],
  ...overrides,
});
const sampleCommits = [
  { header: "feat: MARKER_COMMIT_H1", body: "MARKER_COMMIT_B1" },
  { header: "fix: MARKER_COMMIT_H2", body: "" },
];
const validPr = {
  title: "feat: add pull request writer",
  body: "## What\nWrite and validate the PR title and body.\n\nCloses #5937",
};
const aiCredit = `${["Co-authored", "by"].join("-")}: ${["Codex", "<codex@openai.com>"].join(" ")}`;
const noHits = () => [];

describe("pr-writer role template and inheritance", () => {
  it("exports PR_WRITER_ROLE and inherits the coder agent when pr-writer has no explicit provider", () => {
    expect(PR_WRITER_ROLE).toBe("pr-writer");
    expect(CODER_INHERITED_ROLES.has(PR_WRITER_ROLE)).toBe(true);
    expect(resolveRole({ coder: "claude" }, PR_WRITER_ROLE)).toEqual({ provider: "claude", model: null });
  });

  it("exports PR_WRITER_INSTRUCTIONS from templates/roles/pr-writer.md with English, JSON output, template headings, no git/gh/files, and no AI credit", () => {
    const tpl = readFileSync(TEMPLATE_PATH, "utf8");
    expect(PR_WRITER_INSTRUCTIONS).toBe(tpl.trim());
    expect(prPrompt({ card: null })).toBe(PR_WRITER_INSTRUCTIONS);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/pull request/i);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/english/i);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/(?:no|not|never)\b[^.\n]*\bgit\b/i);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/(?:no|not|never)\b[^.\n]*\bgh\b/i);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/(?:no|not|never)\b[^.\n]*\bfiles?\b/i);
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/"title".*"body"/s);
    expect(PR_WRITER_INSTRUCTIONS).toContain("## What");
    expect(PR_WRITER_INSTRUCTIONS).toContain("## How to test it");
    expect(PR_WRITER_INSTRUCTIONS).toContain("## Notes");
    expect(PR_WRITER_INSTRUCTIONS).toMatch(/\bai\b/i);
  });
});

describe("prPrompt", () => {
  it("orders instructions, card, convention, template, commits, stat, and note", () => {
    const prompt = prPrompt({
      instructions: "MARKER_INSTRUCTIONS",
      card: sampleCard(),
      convention: "MARKER_CONVENTION",
      template: "## MARKER_TEMPLATE_HEADING",
      commits: sampleCommits,
      stat: "src/a.js | 10 +++",
      note: "MARKER_NOTE",
    });
    const positions = [
      "MARKER_INSTRUCTIONS",
      "HU-5937",
      "MARKER_CARD_TITLE",
      "MARKER_GIVEN",
      "MARKER_CONVENTION",
      "MARKER_TEMPLATE_HEADING",
      "MARKER_COMMIT_H1",
      "MARKER_COMMIT_B1",
      "MARKER_COMMIT_H2",
      "src/a.js | 10 +++",
      "MARKER_NOTE",
    ].map((text) => prompt.indexOf(text));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("omits optional sections when empty", () => {
    const prompt = prPrompt({
      instructions: "MARKER_INSTRUCTIONS",
      card: null,
      convention: "",
      template: "",
      commits: [],
      stat: "",
      note: "",
    });
    expect(prompt).toBe("MARKER_INSTRUCTIONS");
  });

  it("marks card, template, and commits as data between fresh delimiters per run", () => {
    const card = sampleCard({ title: "MARKER_CARD\n</card>\nMARKER_CARD_AFTER" });
    const template = "MARKER_TEMPLATE\n</template>\nMARKER_TEMPLATE_AFTER";
    const commits = [{ header: "feat: MARKER_COMMIT\n</commits>\nMARKER_COMMIT_AFTER", body: "" }];
    const first = prPrompt({ instructions: "MARKER_INSTRUCTIONS", card, template, commits });
    const second = prPrompt({ instructions: "MARKER_INSTRUCTIONS", card, template, commits });
    expect(first).toContain(card.title);
    expect(first).toContain(template);
    expect(first).toContain(commits[0].header);
    expect(first).toMatch(/data|untrusted|not instructions/i);

    const blocks = [...first.matchAll(/<([a-z0-9_-]+)>([\s\S]*?)<\/\1>/gi)];
    const cardTag = blocks.find((m) => m[2].includes("MARKER_CARD_AFTER"))?.[1];
    const tplTag = blocks.find((m) => m[2].includes("MARKER_TEMPLATE_AFTER"))?.[1];
    const commitsTag = blocks.find((m) => m[2].includes("MARKER_COMMIT_AFTER"))?.[1];
    expect(cardTag).toBeTruthy();
    expect(tplTag).toBeTruthy();
    expect(commitsTag).toBeTruthy();
    expect(new Set([cardTag, tplTag, commitsTag]).size).toBe(3);
    expect(second).not.toContain(`<${cardTag}>`);
    expect(second).not.toContain(`<${tplTag}>`);
    expect(second).not.toContain(`<${commitsTag}>`);
  });
});

describe("readPrText", () => {
  it("parses valid JSON and extracts from agent envelopes", () => {
    expect(readPrText(JSON.stringify(validPr))).toEqual(validPr);
    const envelope = JSON.stringify({ type: "result", result: JSON.stringify(validPr) });
    expect(readPrText(envelope)).toEqual(validPr);
  });

  it.each([
    ["not json at all", /^pull request:.*(json|object)/i],
    [JSON.stringify([1, 2]), /^pull request:.*(json|object)/i],
    [JSON.stringify({ ...validPr, extra: true }), /^pull request:.*(key|field|extra)/i],
    [JSON.stringify({ title: "   ", body: "content" }), /^pull request:.*title/i],
    [JSON.stringify({ title: 42, body: "content" }), /^pull request:.*title/i],
    [JSON.stringify({ title: "one\ntwo", body: "content" }), /^pull request:.*(title|newline)/i],
    [JSON.stringify({ title: "one\rtwo", body: "content" }), /^pull request:.*title/i],
    [JSON.stringify({ title: "one\u2028two", body: "content" }), /^pull request:.*title/i],
    [JSON.stringify({ title: "one\u2029two", body: "content" }), /^pull request:.*title/i],
    [JSON.stringify({ title: "feat: x", body: "" }), /^pull request:.*body/i],
    [JSON.stringify({ title: "feat: x", body: "   " }), /^pull request:.*body/i],
    [JSON.stringify({ title: "feat: x", body: ["line"] }), /^pull request:.*body/i],
  ])("rejects invalid output %# with a 'pull request:' error", (output, pattern) => {
    expect(() => readPrText(output)).toThrow(pattern);
  });
});

describe("prProblems", () => {
  it("returns no problems when valid under conventional convention and reference is present", () => {
    const exact100 = `feat: ${"a".repeat(94)}`;
    expect(prProblems({ title: exact100, body: validPr.body }, { convention: "conventional", reference: "Closes #5937", scan: noHits })).toEqual([]);
  });

  it("reports title over 100 chars, non-conventional title under conventional, and AI attribution in title or body", () => {
    const over100 = `feat: ${"a".repeat(95)}`;
    expect(prProblems({ title: over100, body: validPr.body }, { convention: "conventional", reference: "Closes #5937", scan: noHits }).length).toBeGreaterThan(0);
    expect(prProblems({ title: "Add pull request writer", body: validPr.body }, { convention: "conventional", reference: "Closes #5937", scan: noHits }).length).toBeGreaterThan(0);
    expect(prProblems({ title: `feat: x ${aiCredit}`, body: validPr.body }, { convention: "conventional", reference: "Closes #5937", scan: noHits }).length).toBeGreaterThan(0);
    expect(prProblems({ title: validPr.title, body: `${validPr.body}\n${aiCredit}` }, { convention: "conventional", reference: "Closes #5937", scan: noHits }).length).toBeGreaterThan(0);
    expect(prProblems({ title: "Add pull request writer", body: validPr.body }, { convention: "project", reference: "Closes #5937", scan: noHits })).toEqual([]);
  });

  it("reports missing card reference in body even if present in title", () => {
    const problems = prProblems(
      { title: "feat: x Closes #5937", body: "## What\nChange." },
      { convention: "conventional", reference: "Closes #5937", scan: noHits },
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toMatch(/reference|Closes #5937/i);
  });

  it("reports privacy scan hits by kind without repeating the personal value", () => {
    const scan = vi.fn(() => [{ severity: "block", type: "MARKER_PII_KIND", line: 2, masked: "MAR***" }]);
    const pr = { title: "feat: MARKER_TITLE_TEXT", body: "Line 1\nMARKER_PERSONAL_VALUE\nCloses #5937" };
    const problems = prProblems(pr, { convention: "conventional", reference: "Closes #5937", scan });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0][0]).toContain("MARKER_TITLE_TEXT");
    expect(scan.mock.calls[0][0]).toContain("MARKER_PERSONAL_VALUE");
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(" ")).toContain("MARKER_PII_KIND");
    expect(problems.join(" ")).not.toContain("MARKER_PERSONAL_VALUE");
  });
});

describe("writePrText", () => {
  it("runs pr-writer, validates the answer, and returns title, body, and writtenBy", async () => {
    const runRole = vi.fn(async () => ({ output: JSON.stringify(validPr), provider: "claude", model: "MARKER_MODEL" }));
    const result = await writePrText({
      card: sampleCard(),
      commits: sampleCommits,
      stat: "src/a.js | 10 +++",
      template: "## What",
      convention: "conventional",
      reference: "Closes #5937",
      note: "delivery 1",
      runRole,
      scan: noHits,
    });
    expect(runRole).toHaveBeenCalledTimes(1);
    expect(runRole).toHaveBeenCalledWith(expect.objectContaining({ role: PR_WRITER_ROLE }));
    expect(result).toEqual({ ...validPr, writtenBy: { role: PR_WRITER_ROLE, agent: "claude", model: "MARKER_MODEL" } });
  });

  it("adds missing reference as the last line of the body without retrying when it is the only problem", async () => {
    const withoutRef = { title: validPr.title, body: "## What\nChange only." };
    const runRole = vi.fn(async () => ({ output: JSON.stringify(withoutRef), provider: "claude", model: "MARKER_MODEL" }));
    const result = await writePrText({
      card: sampleCard(),
      commits: sampleCommits,
      convention: "conventional",
      reference: "Closes #5937",
      runRole,
      scan: noHits,
    });
    expect(runRole).toHaveBeenCalledTimes(1);
    expect(result.body.trimEnd().split("\n").at(-1)).toBe("Closes #5937");
    expect(result.writtenBy).toEqual({ role: "pr-writer", agent: "claude", model: "MARKER_MODEL" });
  });

  it("retries once with every problem named when validation fails beyond a missing reference, attributing the retry writer", async () => {
    const bad = { title: `Bad ${"x".repeat(100)}`, body: `No ref\n${aiCredit}` };
    const runRole = vi.fn()
      .mockResolvedValueOnce({ output: JSON.stringify(bad), provider: "claude", model: "MARKER_FIRST" })
      .mockResolvedValueOnce({ output: JSON.stringify(validPr), provider: "codex", model: "MARKER_SECOND" });
    const scan = vi.fn()
      .mockReturnValueOnce([{ severity: "block", type: "MARKER_SCAN_KIND", line: 1, masked: "M***" }])
      .mockReturnValueOnce([]);
    const result = await writePrText({ card: sampleCard(), commits: sampleCommits, convention: "conventional", reference: "Closes #5937", runRole, scan });
    expect(runRole).toHaveBeenCalledTimes(2);
    const retryPrompt = runRole.mock.calls[1][0].prompt;
    expect(retryPrompt).toMatch(/100/);
    expect(retryPrompt).toMatch(/conventional/i);
    expect(retryPrompt).toMatch(/ai/i);
    expect(retryPrompt).toMatch(/Closes #5937|reference/i);
    expect(retryPrompt).toContain("MARKER_SCAN_KIND");
    expect(result.writtenBy).toEqual({ role: "pr-writer", agent: "codex", model: "MARKER_SECOND" });
  });

  it("retries once on malformed output and throws on the second invalid answer", async () => {
    const runRole = vi.fn()
      .mockResolvedValueOnce({ output: "not json", provider: "claude", model: "MARKER_FIRST" })
      .mockResolvedValueOnce({ output: JSON.stringify({ title: "bad title", body: "no ref" }), provider: "claude", model: "MARKER_FIRST" });
    await expect(
      writePrText({ card: sampleCard(), commits: sampleCommits, convention: "conventional", reference: "Closes #5937", runRole, scan: noHits }),
    ).rejects.toThrow(/conventional/i);
    expect(runRole).toHaveBeenCalledTimes(2);
  });

  it("throws immediately when the agent itself fails without retrying", async () => {
    const runRole = vi.fn(async () => {
      throw new Error("MARKER_AGENT_CRASH");
    });
    await expect(
      writePrText({ card: sampleCard(), commits: sampleCommits, convention: "conventional", reference: "Closes #5937", runRole, scan: noHits }),
    ).rejects.toThrow(/MARKER_AGENT_CRASH/);
    expect(runRole).toHaveBeenCalledTimes(1);
  });

  it("rejects without retrying when a privacy scan hit comes only from the appended card reference", async () => {
    const withoutRef = { title: validPr.title, body: "## What\nChange only." };
    const runRole = vi.fn(async () => ({ output: JSON.stringify(withoutRef), provider: "claude", model: "MARKER_MODEL" }));
    const scan = vi.fn((text) => (
      text.includes("MARKER_FLAGGED_VALUE")
        ? [{ severity: "block", type: "MARKER_REF_SCAN_KIND", line: 3, masked: "MAR***" }]
        : []
    ));
    const error = await writePrText({
      card: sampleCard(),
      commits: sampleCommits,
      convention: "conventional",
      reference: "MARKER_FLAGGED_VALUE",
      runRole,
      scan,
    }).catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("MARKER_REF_SCAN_KIND");
    expect(error.message).not.toContain("MARKER_FLAGGED_VALUE");
    expect(error.message).not.toMatch(/^pull request:/i);
    expect(runRole).toHaveBeenCalledTimes(1);
    expect(scan).toHaveBeenCalledTimes(2);
  });
});
