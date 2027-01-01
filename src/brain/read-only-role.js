// HU-5935/HU-5936 (ADR 0090): a role that only answers (card-writer, commiter) runs read only on the agent resolveRole gives
// it, else the panel's coder; out of quota, on its backups in the same command.
import { createAgent } from "../agents/index.js";
import { resolveRole } from "../config/role-resolver.js";
import { orderedChain, withRoleModel } from "./role-fallback-chain.js";
import { callLimits, whyGone } from "../agents/call-limits.js";
import { quotaAnswerOf, takesOver } from "../review/reviewer-backups.js";
import { withOwnError } from "../review/reviewer-fallback.js";
import { createLogger } from "../utils/logger.js";

/** runRole({ prompt }) → { output, provider, model } for `role`; throws naming the role when no agent resolves for it. */
export function readOnlyRoleRunner(config, role) {
  const first = resolveRole(config, role);
  if (!first.provider) throw new Error(`no agent resolves for the ${role}: declare roles.${role} or the panel's coder`);
  const chain = config?.roles?.[role]?.fallback ?? config?.roles?.coder?.fallback;
  const links = [first, ...orderedChain(chain, () => null).ordered.map(({ link }) => link)];
  const logger = createLogger();
  return async ({ prompt }) => {
    for (const [i, link] of links.entries()) {
      const agent = createAgent(link.provider, withRoleModel(config, role, link.provider, link.model), logger);
      const result = withOwnError(await agent.reviewTask({ prompt, role, ...callLimits(config) }).catch(quotaAnswerOf), prompt); // HU-6307
      if (result.ok) return { output: result.output, provider: link.provider, model: link.model ?? result.model ?? null };
      const next = links[i + 1];
      if (!next || !takesOver(result)) throw new Error(`the ${role} (${link.provider}) failed: ${result.error}`);
      logger.warn(`the ${role}'s agent ${link.provider} ${whyGone(result)}: switching to its backup ${next.provider}`);
    }
  };
}
