// HU-5329: the tester's prompt carries the card's criteria and allows only test files.
import { expect, it } from "vitest";
import { buildTesterPrompt } from "../../src/prompts/tester.js";

it("carries the card, its criteria and the RAG, and allows only test files that fail now", () => {
  const card = { huId: "HU-7", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "When slugified Then it is kebab-case" }] };
  const prompt = buildTesterPrompt({ card, rag: "## RAG hits" });
  for (const text of ["## Card HU-7", "Then it is kebab-case", "## RAG hits", "ONLY test files", "Never touch non-test source", "must fail now"]) expect(prompt).toContain(text);
});
