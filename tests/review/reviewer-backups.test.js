// HU-5674: kj review walks roles.reviewer.fallback from the link that answered, never from its provider's name: a follow-up
// goes on down the chain, a backup's AccountsExhaustedError leads on to the candidates, and auto_fallback false walks nothing.
import { describe, expect, it, vi } from "vitest";
import { AccountsExhaustedError } from "../../src/accounts/exhausted.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { outOfQuota, quotaAnswerOf } from "../../src/review/reviewer-backups.js";
import { createNoopLogger } from "../_fixtures/loggers.js";

const QUOTA = { ok: false, error: "You've hit your usage limit" };
const EXHAUSTED = new AccountsExhaustedError("accounts: every account is out of its limit");
const GHOST = { id: "R-1", severity: "high", category: "correctness", file: "ghost.js", line: 1, description: "d", suggested_fix: "f" };
const verdict = (approved, issues = []) => ({ ok: true, output: JSON.stringify({ approved, blocking_issues: issues, non_blocking_suggestions: [], summary: "s", confidence: 0.9 }) });
// Its answers in turn: an error is thrown, anything else returned.
const agentOf = (...answers) => ({ reviewTask: vi.fn(async () => { const next = answers.shift(); if (next instanceof Error) throw next; return next; }) });
const authenticated = (...names) => names.map((name) => ({ name, installed: true, authenticated: true }));
const said = (logger, pattern) => logger.warn.mock.calls.flat().filter((line) => pattern.test(line)).length;
// The host's link is skipped; agy and opencode back codex up, in this order.
const CHAIN = { provider: "claude", fallback: { provider: "agy", model: "g", fallback: { provider: "opencode", model: "o" } } };

function review({ agents, fallback = CHAIN, autoFallback, statuses = authenticated("agy", "opencode", "copilot") }) {
  const [calls, logger] = [[], createNoopLogger()];
  const createAgentFn = (who, cfg) => { calls.push([who, cfg.roles.reviewer.model ?? null]); return agents[who]; };
  const config = { roles: { coder: { provider: "claude" }, reviewer: { provider: "codex", fallback } }, reviewer_options: { auto_fallback: autoFallback } };
  const run = runOneShotReview({ diff: "diff --git a/x.js b/x.js\n+const ok = true;\n", config, logger, hostAgent: "claude", createAgentFn, candidateStatusFn: async () => statuses, persist: false });
  return { calls, logger, run };
}

it.each([[QUOTA, true], [{ ok: false, error: "429 rate limit exceeded" }, true], [quotaAnswerOf(EXHAUSTED), true], [{ ok: false, error: "401 Unauthorized" }, false], [{ ok: true, output: "{}" }, false]])(
  "outOfQuota(%j) is %s", (answer, expected) => expect(outOfQuota(answer)).toBe(expected));

describe("kj review walks the reviewer's configured backups from whoever answered (HU-5674)", () => {
  it.each([
    ["agy; the follow-up returns a quota error", CHAIN.fallback, { agy: [verdict(false, [GHOST]), QUOTA] }, [["agy", "g"]]],
    ["agy; the follow-up throws AccountsExhaustedError", CHAIN.fallback, { agy: [verdict(false, [GHOST]), EXHAUSTED] }, [["agy", "g"]]],
    ["agy g2, the second of two agy links", { provider: "agy", model: "g1", fallback: { ...CHAIN.fallback, model: "g2" } }, { agy: [QUOTA, verdict(false, [GHOST]), QUOTA] }, [["agy", "g1"], ["agy", "g2"]]],
    ["codex c2, not the declared codex", { ...CHAIN.fallback, provider: "codex", model: "c2" }, { codex: [QUOTA, verdict(false, [GHOST]), QUOTA] }, [["codex", "c2"]]],
  ])("the backup that answered (%s) is asked the follow-up on its own model, and out of quota hands it to the link after its own", async (_, backups, answers, walked) => {
    const agents = Object.fromEntries(Object.entries({ codex: [QUOTA], opencode: [verdict(true)], ...answers }).map(([who, list]) => [who, agentOf(...list)]));
    const { calls, logger, run } = review({ agents, fallback: { ...CHAIN, fallback: backups } });
    await expect(run).resolves.toMatchObject({ verdict: "approved", reviewer: "opencode" });
    expect(calls).toEqual([["codex", null], ...walked, walked.at(-1), ["opencode", "o"]]);
    expect(said(logger, new RegExp(`reviewer ${walked.at(-1)[0]} hit its quota or rate limit → its configured backup opencode \\(o\\)`))).toBe(1);
    expect(said(logger, /skipped the reviewer's backup claude: it is the host/)).toBe(1);
  });

  it.each([["on the review", [EXHAUSTED], [["opencode", "o"]]], ["on the follow-up", [verdict(false, [GHOST]), EXHAUSTED], [["opencode", "o"], ["opencode", "o"]]]])(
    "the last backup's AccountsExhaustedError %s goes on to the first authenticated candidate, no spent backup", async (_, answers, last) => {
      const { calls, run } = review({ agents: { codex: agentOf(QUOTA), agy: agentOf(QUOTA), opencode: agentOf(...answers), copilot: agentOf(verdict(true)) } });
      await expect(run).resolves.toMatchObject({ verdict: "approved", reviewer: "copilot" });
      expect(calls).toEqual([["codex", null], ["agy", "g"], ...last, ["copilot", null]]);
    });

  it("a candidate out of quota on the follow-up is never handed back to a spent backup", async () => {
    const { calls, run } = review({ agents: { codex: agentOf(QUOTA), agy: agentOf(QUOTA), opencode: agentOf(QUOTA), copilot: agentOf(verdict(false, [GHOST]), QUOTA) } });
    await expect(run).rejects.toThrow(/reviewer copilot sin cuota/);
    expect(calls).toEqual([["codex", null], ["agy", "g"], ["opencode", "o"], ["copilot", null], ["copilot", null]]);
  });

  it.each([
    ["without a configured backup, its AccountsExhaustedError", null, undefined, EXHAUSTED, "toBe", EXHAUSTED],
    ["with auto_fallback false and a backup, its AccountsExhaustedError", CHAIN, false, EXHAUSTED, "toBe", EXHAUSTED],
    ["with auto_fallback false and a backup, its quota error", CHAIN, false, QUOTA, "toThrow", `reviewer codex failed: ${QUOTA.error}`],
  ])("%s stands as before: only the declared reviewer is asked, no backup nor candidate", async (_, fallback, autoFallback, answer, matcher, expected) => {
    const { calls, logger, run } = review({ agents: { codex: agentOf(answer) }, fallback, autoFallback });
    await expect(run).rejects[matcher](expected);
    expect([calls, said(logger, /backup/)]).toEqual([[["codex", null]], 0]);
  });
});
