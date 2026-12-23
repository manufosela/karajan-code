// HU-5329: the tester's prompt (pure). Another agent than the coder writes the card's tests first.
const RULES = `## Rules
- Write ONLY test files that encode the card's acceptance criteria and acceptance tests above, with the project's own test framework and test folders (look at the existing tests first).
- The tests must fail now, because the behaviour is not built yet. Do not build it. Never touch non-test source, config or docs: kj refuses the whole run if you do.
- The tests fix the public interface the criteria name (modules, functions, commands, outputs). When done, say which test files you wrote.
- Every test case asserts in its own body with the framework's own assertion (\`expect\` in Vitest or Jest, \`assert\` in pytest): a helper may return values to assert, never assert for it (static analysis reports a test without a visible assertion, and nobody may change your tests later).
- Sentinel values a test checks for use a MARKER_ prefix (e.g. MARKER_CODE_HU7): never SECRET, TOKEN, KEY or PASSWORD prefixes nor high-entropy literals, which secret scanners flag and nobody may rename later.`;

/** @param {{card: {huId: string, section: string, acceptanceTests: Array<{content: string}>}, rag: string|null}} args */
export function buildTesterPrompt({ card, rag, findings = null, notebook = null, orchestratorNote = null }) {
  const criteria = card.acceptanceTests.map((t) => t.content.trim()).join("\n\n");
  const contract = notebook && `${notebook}\n\nWrite one failing test per contract item you can test (use case, corner case, security concern, applicable rule); an item no test can check needs none.`;
  return [`You are the TESTER of card ${card.huId}. Another agent, the coder, builds the behaviour after you and may not change your tests.`, card.section, "## Acceptance criteria", criteria, orchestratorNote && `## Note from the agent that orchestrates (context only: the card and its criteria stay the contract)\n${orchestratorNote.trim()}`, contract, findings && `## Retry: fix these findings in your tests\n${findings}`, rag, RULES].filter(Boolean).join("\n\n");
}
