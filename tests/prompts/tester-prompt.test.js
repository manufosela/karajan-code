// HU-5329: the tester's prompt carries the card's criteria and allows only test files.
import { expect, it } from "vitest";
import { buildTesterPrompt } from "../../src/prompts/tester.js";

it("carries the card, its criteria and the RAG, and allows only test files that fail now", () => {
  const card = { huId: "HU-7", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "When slugified Then it is kebab-case" }] };
  for (const text of ["## Card HU-7", "Then it is kebab-case", "## RAG hits", "ONLY test files", "Never touch non-test source", "must fail now"]) expect(buildTesterPrompt({ card, rag: "## RAG hits" })).toContain(text);
  expect(buildTesterPrompt({ card, rag: "## RAG hits" })).not.toContain("## Retry"); // HU-5466: only a retry carries review findings
});

it("asks for marker strings that secret scanners do not flag (HU-5448)", () => {
  const prompt = buildTesterPrompt({ card: { huId: "HU-7", section: "", acceptanceTests: [] }, rag: null });
  for (const text of ["MARKER_", "SECRET, TOKEN, KEY or PASSWORD", "high-entropy"]) expect(prompt).toContain(text);
});

it("asks for every assertion in the test body, which Sonar S2699 sees (HU-5464)", () => {
  const prompt = buildTesterPrompt({ card: { huId: "HU-7", section: "", acceptanceTests: [] }, rag: null });
  for (const text of ["asserts in its own body with the framework's own assertion", "`expect` in Vitest or Jest, `assert` in pytest", "a helper may return values to assert, never assert for it"]) expect(prompt).toContain(text);
});
