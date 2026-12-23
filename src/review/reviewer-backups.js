/**
 * HU-5674: roles.reviewer.fallback, connected to kj review. When the reviewer's
 * agent runs out of quota or hits a rate limit, the declared backups review in
 * the same command, in order, each with its own provider and model. A backup
 * that is the host or the panel coder is skipped and said: no agent reviews its
 * own work. With no backup left, the caller goes on as before (candidates, menu).
 */
import { AccountsExhaustedError } from "../accounts/exhausted.js";
import { MAX_CHAIN_LINKS, withRoleModel } from "../brain/role-fallback-chain.js";
import { hasQuotaStatus, isQuotaExhausted } from "./reviewer-fallback.js";

/** A throw because every registered account is out of its limit reads as an out-of-quota answer; any other throw propagates. */
export function quotaAnswerOf(err) {
  if (err instanceof AccountsExhaustedError) return { ok: false, error: err.message, thrown: err };
  throw err;
}

/** True when the answer failed for lack of quota or a rate limit, told by its type, its structured status or code (HU-6023), or its message. */
export const outOfQuota = (answer) => !answer?.ok && (Boolean(answer?.thrown) || hasQuotaStatus(answer) || isQuotaExhausted(answer?.error));

/** False with reviewer_options.auto_fallback: false, which turns every reviewer failover off: no backup, no candidate. */
export const autoFallbackOn = (config) => config?.reviewer_options?.auto_fallback ?? true;

/**
 * Without reviewer_options.model, the declared reviewer's legacy pin, which getRoleModel falls back to when the role pins
 * no model (a codex model name means nothing to opencode): any other reviewer runs on its own model or its provider's default.
 */
export const withoutLegacyPin = (config) => ({ ...config, reviewer_options: { ...config?.reviewer_options, model: null } });

const authorOf = (provider, { hostAgent, coder }) => {
  if (provider === hostAgent) return "host";
  return provider === coder ? "panel coder" : null;
};

/** The configured backups in order, at most MAX_CHAIN_LINKS links (a skipped one counted), never the host nor the panel coder; none with auto_fallback off. */
export function* reviewerBackups(config, { hostAgent, coder, logger }) {
  if (!autoFallbackOn(config)) return;
  let link = config?.roles?.reviewer?.fallback;
  for (let depth = 1; link?.provider && depth <= MAX_CHAIN_LINKS; depth++, link = link.fallback) {
    const author = authorOf(link.provider, { hostAgent, coder });
    if (author) logger?.warn?.(`⚠ skipped the reviewer's backup ${link.provider}: it is the ${author}, and no agent reviews its own work`);
    else yield { provider: link.provider, model: link.model ?? null };
  }
  if (link?.provider) logger?.warn?.(`⚠ the reviewer's backups after the first ${MAX_CHAIN_LINKS} are ignored: a longer chain is a config smell, not a plan`);
}

/**
 * Asks each backup in turn while the answer is out of quota.
 * @returns {Promise<{result: object, link: object}>} the last answer and the link that gave it (`from` when no backup was asked).
 */
async function walkBackups({ answer, from, backups, attempt, logger }) {
  let [result, link] = [answer, from];
  while (outOfQuota(result)) {
    const backup = backups.next().value;
    if (!backup) break;
    const model = backup.model ? ` (${backup.model})` : "";
    logger?.warn?.(`⚠ reviewer ${link.provider} hit its quota or rate limit → its configured backup ${backup.provider}${model} reviews in this command`);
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
export function reviewerChain(config, { reviewer, hostAgent, coder, logger }) {
  let links;
  const linksOf = () => (links ??= [...reviewerBackups(config, { hostAgent, coder, logger })]
    .map((link, i) => ({ ...link, at: i + 1, config: withoutLegacyPin(withRoleModel(config, "reviewer", link.provider, link.model)) })));
  function* after(link) {
    if (Number.isInteger(link.at)) yield* linksOf().slice(link.at);
  }
  const isBackup = (link) => link.at > 0;
  return {
    /** The declared reviewer's link: the chain's head, on the config as it is. */
    declared: { provider: reviewer, config, at: 0 },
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
