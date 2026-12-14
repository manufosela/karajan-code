/**
 * HU-5675: roles.solomon.fallback, connected to kj solomon. When Solomon's agent runs out of quota, hits a
 * rate limit or has every account out of its limit, the declared backups arbitrate in the same command, in
 * order, each with its own provider and model. A backup that is the brain (host) or any reviewer of the loop
 * is skipped and said: the arbiter is always a third AI.
 */
import { MAX_CHAIN_LINKS, withRoleModel } from "../brain/role-fallback-chain.js";

/**
 * The config a backup arbitrates with: its provider and model. Naming no model, it runs on its provider's default, never the
 * coder's: without roles.solomon.model, getRoleModel("solomon") falls back to coder_options.model, so that legacy pin goes too.
 */
export const backupConfig = (config, { provider, model }) => {
  const run = withRoleModel(config, "solomon", provider, model);
  return model ? run : { ...run, coder_options: { ...config?.coder_options, model: null } };
};

/** Why a provider can never arbitrate, or null: it is the brain or a reviewer of the loop. */
const barredAs = (provider, { hostAgent, reviewers }) => {
  if (provider === hostAgent) return "the brain (host)";
  return reviewers.includes(provider) ? "a reviewer of the loop" : null;
};

/** The configured backups in order, at most MAX_CHAIN_LINKS links (a skipped one counted), never the brain nor a reviewer. */
export function* solomonBackups(config, { hostAgent, reviewers, logger }) {
  let link = config?.roles?.solomon?.fallback;
  for (let depth = 1; link?.provider && depth <= MAX_CHAIN_LINKS; depth++, link = link.fallback) {
    const barred = barredAs(link.provider, { hostAgent, reviewers });
    if (barred) logger?.warn?.(`⚠ skipped the solomon backup ${link.provider}: it is ${barred}, and the arbiter is never one of them (a third AI)`);
    else yield { provider: link.provider, model: link.model ?? null };
  }
}
