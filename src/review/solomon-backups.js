/**
 * HU-5675: roles.solomon.fallback, connected to kj solomon. When Solomon's agent runs out of quota, hits a
 * rate limit or has every account out of its limit, the declared backups arbitrate in the same command, in
 * order, each with its own provider and model. A backup that is the brain (host) or a reviewer of the loop
 * still arbitrates (ADR 0090): it is said and the ruling is marked as the same AI.
 */
import { orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { resolveRole } from "../config/role-resolver.js";
import { runningFamily } from "./reviewer-backups.js";
import { loopAgents, repeatOf } from "./solomon-family.js";

/**
 * The config a backup arbitrates with: its provider and model. Naming no model, it runs on its provider's default, never the
 * coder's: withRoleModel clears the coder_options.model pin that getRoleModel("solomon") would fall back to.
 */
export const backupConfig = (config, { provider, model }) => withRoleModel(config, "solomon", provider, model);

/** HU-6163: what a backup runs, as resolveRole reads its config: a pin its provider cannot take is dropped. */
const runsOf = (config, link) => resolveRole(backupConfig(config, link), "solomon");

/**
 * The configured backups in order, at most MAX_CHAIN_LINKS links. A backup that repeats the brain or a reviewer, by its CLI
 * or (HU-6163) by the model family it runs, still arbitrates (ADR 0090): it is said, and carries `sameAi` so the ruling is
 * marked as bias.
 */
export function* solomonBackups(config, { hostAgent, reviewers, logger }) {
  const loop = loopAgents(config, { hostAgent, reviewers });
  // HU-6163: judged by what it runs (repeatOf drops a pin kj saw retire): one of the loop's CLIs, else its model family.
  const repeated = (provider, model) => {
    const runs = runsOf(config, { provider, model });
    const repeat = repeatOf(runs.provider, runs.model, loop);
    return repeat.barred ?? repeat.family ?? null;
  };
  const { ordered } = orderedChain(config?.roles?.solomon?.fallback, repeated);
  for (const { link, bias: barred } of ordered) { // the independent backups first; a repeated AI only once they are spent
    if (barred) logger?.warn?.(`⚠ the solomon backup ${link.provider} is ${barred}: it arbitrates, and its ruling is marked as the same AI`);
    yield { provider: link.provider, model: link.model ?? null, ...(barred ? { sameAi: `${link.provider} is also ${barred}` } : {}) };
  }
}

/** HU-6163: true when the family of the model a backup runs is known (agy on its own default runs a Gemini one). */
const runsKnownFamily = (config, link) => {
  const runs = runsOf(config, link);
  return Boolean(runningFamily(runs.provider, runs.model));
};

/**
 * HU-6163 (ADR 0090): the chain when the arbiter kj picked repeats a family of the loop, so it arbitrates last: the independent
 * backups first, in their order, then `picked`, then the backups that repeat an AI. A declared Solomon yields only to a backup
 * of a known family, as it does to an installed agent: an independent one whose family nobody knows follows it.
 */
export function* pickedLast(picked, backups, { config, declared }) {
  const afterPicked = [];
  let link = backups.next().value;
  for (; link && !link.sameAi; link = backups.next().value) {
    if (!declared || runsKnownFamily(config, link)) yield link;
    else afterPicked.push(link);
  }
  yield picked;
  yield* afterPicked;
  if (!link) return;
  yield link;
  yield* backups;
}
