/**
 * HU-5674: roles.reviewer.fallback, connected to kj review. When the reviewer's
 * agent runs out of quota or hits a rate limit, the declared backups review in
 * the same command, in order, each with its own provider and model. A backup
 * that is the host or the panel coder still reviews (ADR 0090): it is said and
 * its verdict is marked as the same AI. With no backup, the caller goes on as
 * before (candidates, menu).
 */
import { AccountsExhaustedError } from "../accounts/exhausted.js";
import { backupMayRun, whyGone } from "../agents/call-limits.js";
import { MAX_CHAIN_LINKS, orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { effectiveFamily, resolveRole } from "../config/role-resolver.js";
import { runningFamily, twoFamilies } from "../config/same-ai.js";
import { hasQuotaStatus, isQuotaExhausted, judgedError } from "./reviewer-fallback.js";

export { runningFamily }; // HU-6163: shared with the tester and kj init in same-ai.js; the review's readers keep this path

/** A throw because every registered account is out of its limit reads as an out-of-quota answer; any other throw propagates. */
export function quotaAnswerOf(err) {
  if (err instanceof AccountsExhaustedError) return { ok: false, error: err.message, thrown: err };
  throw err;
}

/** True when the answer failed for lack of quota or a rate limit, told by its type, its structured status or code (HU-6023), or its message. */
export const outOfQuota = (answer) => !answer?.ok && !answer?.timedOut && (Boolean(answer?.thrown) || hasQuotaStatus(answer) || isQuotaExhausted(judgedError(answer)));

/** HU-6350: the answers a backup takes over: out of quota, or none within the call's limits (which marks no quota). */
export const takesOver = (answer) => backupMayRun(answer) || outOfQuota(answer);

/** False with reviewer_options.auto_fallback: false, which turns every reviewer failover off: no backup, no candidate. */
export const autoFallbackOn = (config) => config?.reviewer_options?.auto_fallback ?? true;

/**
 * Without reviewer_options.model, the declared reviewer's legacy pin, which getRoleModel falls back to when the role pins
 * no model (a codex model name means nothing to opencode): any other reviewer runs on its own model or its provider's default.
 */
export const withoutLegacyPin = (config) => ({ ...config, reviewer_options: { ...config?.reviewer_options, model: null } });

/** The config a backup reviews with: its own provider and model, never the declared reviewer's legacy pin. */
const backupConfig = (config, provider, model) => withoutLegacyPin(withRoleModel(config, "reviewer", provider, model));

// HU-6104: who wrote the work as the panel coder, each with its family: every agent and model kj code ran the card's
// coder on (`coders`, recorded as they ran), else the declared coder and the model it runs.
const codersOf = ({ coder, coderModel, coders }) =>
  coders?.map(({ provider, model }) => ({ provider, family: effectiveFamily(provider, model) }))
    ?? [{ provider: coder, family: runningFamily(coder, coderModel) }];

export const authorOf = (provider, { hostAgent, coder, model = null, coderModel = null, coders = null }) => {
  if (provider === hostAgent) return "host";
  // HU-6104: the coder's CLI is its AI unless the models both run prove two families, and another CLI running a model
  // of an author's family is no other AI. The host is told by its CLI's family: kj never sees the model it runs.
  const family = runningFamily(provider, model);
  const authors = codersOf({ coder, coderModel, coders });
  if (authors.some((c) => c.provider === provider && !twoFamilies(family, c.family))) return "panel coder";
  if (!family) return null;
  if (family === effectiveFamily(hostAgent)) return `${family} family of the host`;
  return authors.some((c) => c.family === family) ? `${family} family of the panel coder` : null;
};

/**
 * HU-6104: the agent of the review whose family nobody knows (the reviewer, the host or the panel coder), or null.
 * Its review is no proof of another AI, so kj says the family is unknown instead of calling it cross-AI.
 */
export const unknownFamilyOf = (provider, { hostAgent, coder, model = null, coderModel = null, coders = null }) => {
  if (!runningFamily(provider, model)) return provider;
  if (hostAgent && !effectiveFamily(hostAgent)) return hostAgent;
  return codersOf({ coder, coderModel, coders }).find((c) => c.provider && !c.family)?.provider ?? null;
};

/** HU-5945: the mark a verdict carries when the AI that gave it also wrote the work under review. */
export const sameAiMark = (provider, author) => (author ? `${provider} is also the ${author}` : null);

/**
 * The configured backups in order, at most MAX_CHAIN_LINKS links; none with auto_fallback off. A backup that is the host
 * or the panel coder still reviews (ADR 0090): it is said, and carries `sameAi` so its verdict is marked as bias.
 */
export function* reviewerBackups(config, { hostAgent, coder, coderModel = null, coders = null, logger }) {
  if (!autoFallbackOn(config)) return;
  // HU-6104: a backup is judged by what it runs, as resolveRole reads its config: a model its provider cannot take or
  // kj saw retire is dropped ("sonnet" on agy runs agy's default Gemini model), so the declared name never decides its family.
  const biasOf = (provider, model) => {
    const runs = resolveRole(backupConfig(config, provider, model), "reviewer");
    return authorOf(runs.provider, { hostAgent, coder, coderModel, coders, model: runs.model });
  };
  const { ordered, overflow } = orderedChain(config?.roles?.reviewer?.fallback, biasOf);
  for (const { link, bias: author } of ordered) { // the independent backups first; a repeated AI only once they are spent
    if (author) logger?.warn?.(`⚠ the reviewer's backup ${link.provider} is the ${author}: it reviews, and its verdict is marked as the same AI`);
    yield { provider: link.provider, model: link.model ?? null, ...(author ? { sameAi: sameAiMark(link.provider, author) } : {}) };
  }
  if (overflow) logger?.warn?.(`⚠ the reviewer's backups after the first ${MAX_CHAIN_LINKS} are ignored: a longer chain is a config smell, not a plan`);
}

/**
 * Asks each backup in turn while the answer is out of quota.
 * @returns {Promise<{result: object, link: object}>} the last answer and the link that gave it (`from` when no backup was asked).
 */
async function walkBackups({ answer, from, backups, attempt, logger }) {
  let [result, link] = [answer, from];
  while (takesOver(result)) {
    const backup = backups.next().value;
    if (!backup) break;
    const model = backup.model ? ` (${backup.model})` : "";
    logger?.warn?.(`⚠ reviewer ${link.provider} ${whyGone(result)} → its configured backup ${backup.provider}${model} reviews in this command`);
    link = backup;
    result = await attempt(backup).catch(quotaAnswerOf);
  }
  return { result, link };
}

/**
 * One review's chain, read the first time a backup is needed (a skipped link is said once). Who answers is
 * kept as its link, never by its provider's name: `{provider, config, at}`, the config carrying its model and
 * `at` its place in the chain, 0 for the declared reviewer and 1.. for each backup. Out of quota, a link hands
 * over to the backups after its place (a follow-up goes on down the chain from the one that answered); a
 * candidate, which has no place, to none, as every backup is spent by then.
 */
export function reviewerChain(config, { reviewer, hostAgent, coder, coderModel = null, coders = null, logger, declaredSameAi = null }) {
  let links;
  const linksOf = () => (links ??= [...reviewerBackups(config, { hostAgent, coder, coderModel, coders, logger })]
    .map((link, i) => ({ ...link, at: i + 1, config: backupConfig(config, link.provider, link.model) })));
  function* after(link) {
    if (Number.isInteger(link.at)) yield* linksOf().slice(link.at);
  }
  const isBackup = (link) => link.at > 0;
  return {
    /** The declared reviewer's link: the chain's head, on the config as it is. */
    declared: { provider: reviewer, config, at: 0, ...(declaredSameAi ? { sameAi: declaredSameAi } : {}) },
    /** Every configured backup: when the candidates are asked, each one is out of quota. */
    backups: () => linksOf().map((link) => link.provider),
    /** `from`'s answer or, while out of quota, each next backup's: the first one that is not, else the last one's. */
    async walk({ from, answer, run }) {
      const walked = await walkBackups({ answer, from, logger, backups: after(from), attempt: run });
      // The declared reviewer's (or a candidate's) own accounts error stands, as before HU-5674; a backup's goes on to the candidates.
      if (walked.result?.thrown && !isBackup(walked.link)) throw walked.result.thrown;
      return walked;
    },
  };
}
