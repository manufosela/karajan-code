/**
 * HU-5675: roles.solomon.fallback, connected to kj solomon. When Solomon's agent runs out of quota, hits a
 * rate limit or has every account out of its limit, the declared backups arbitrate in the same command, in
 * order, each with its own provider and model. A backup that is the brain (host) or a reviewer of the loop
 * still arbitrates (ADR 0090): it is said and the ruling is marked as the same AI.
 */
import { orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";

/**
 * The config a backup arbitrates with: its provider and model. Naming no model, it runs on its provider's default, never the
 * coder's: withRoleModel clears the coder_options.model pin that getRoleModel("solomon") would fall back to.
 */
export const backupConfig = (config, { provider, model }) => withRoleModel(config, "solomon", provider, model);

/** Why a provider can never arbitrate, or null: it is the brain or a reviewer of the loop. */
const barredAs = (provider, { hostAgent, reviewers }) => {
  if (provider === hostAgent) return "the brain (host)";
  return reviewers.includes(provider) ? "a reviewer of the loop" : null;
};

/**
 * The configured backups in order, at most MAX_CHAIN_LINKS links. A backup that repeats the brain or a reviewer
 * still arbitrates (ADR 0090): it is said, and carries `sameAi` so the ruling is marked as bias.
 */
export function* solomonBackups(config, { hostAgent, reviewers, logger }) {
  const { ordered } = orderedChain(config?.roles?.solomon?.fallback, (provider) => barredAs(provider, { hostAgent, reviewers }));
  for (const { link, bias: barred } of ordered) { // the independent backups first; a repeated AI only once they are spent
    if (barred) logger?.warn?.(`⚠ the solomon backup ${link.provider} is ${barred}: it arbitrates, and its ruling is marked as the same AI`);
    yield { provider: link.provider, model: link.model ?? null, ...(barred ? { sameAi: `${link.provider} is also ${barred}` } : {}) };
  }
}
