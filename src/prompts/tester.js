// HU-5329: the tester's prompt (pure). Another agent than the coder writes the card's tests first.
const RULES = `## Rules
- Write ONLY test files that encode the card's acceptance criteria and acceptance tests above, with the project's own test framework and test folders (look at the existing tests first).
- The tests must fail now, because the behaviour is not built yet. Do not build it. Never touch non-test source, config or docs: kj refuses the whole run if you do.
- The tests fix the public interface the criteria name (modules, functions, commands, outputs). When done, say which test files you wrote.
- Every test case asserts in its own body with the framework's own assertion (\`expect\` in Vitest or Jest, \`assert\` in pytest): a helper may return values to assert, never assert for it (static analysis reports a test without a visible assertion, and nobody may change your tests later).
- Sentinel values a test checks for use a MARKER_ prefix (e.g. MARKER_CODE_HU7): never SECRET, TOKEN, KEY or PASSWORD prefixes nor high-entropy literals, which secret scanners flag and nobody may rename later.`;

// HU-6014: an add-tests card covers behaviour that already works: its tests are expected to pass.
const ADD_TESTS_RULES = RULES.replace("- The tests must fail now, because the behaviour is not built yet. Do not build it.", "- The tests cover behaviour that already works, so they are expected to pass now. A test that fails has found a defect: leave it as it is (do not weaken it, do not fix the code) and say so.");

/** @param {{card: {huId: string, section: string, task_type?: string, acceptanceTests: Array<{content: string}>}, rag: string|null}} args */
export function buildTesterPrompt({ card, rag, findings = null, notebook = null, orchestratorNote = null }) {
  const addTests = card.task_type === "add-tests";
  const criteria = card.acceptanceTests.map((t) => t.content.trim()).join("\n\n");
  const item = addTests ? "test" : "failing test";
  const contract = notebook && `${notebook}\n\nWrite one ${item} per contract item you can test (use case, corner case, security concern, applicable rule); an item no test can check needs none.`;
  const intro = addTests ? `You are the TESTER of card ${card.huId}. The card only adds tests for behaviour that already works; no coder builds anything after you.` : `You are the TESTER of card ${card.huId}. Another agent, the coder, builds the behaviour after you and may not change your tests.`;
  return [intro, card.section, "## Acceptance criteria", criteria, orchestratorNote && `## Note from the agent that orchestrates (context only: the card and its criteria stay the contract)\n${orchestratorNote.trim()}`, contract, findings && `## Retry: fix these findings in your tests\n${findings}`, rag, addTests ? ADD_TESTS_RULES : RULES].filter(Boolean).join("\n\n");
}
