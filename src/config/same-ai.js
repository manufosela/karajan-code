/**
 * HU-6163: whether an agent is the same AI as another, by the model family each runs and not only by its CLI's name
 * (the reviewer since HU-6104, Solomon, the tester and kj init). One CLI is one AI unless both run known, different
 * families (agy on Gemini and agy on Claude are two AIs); another CLI is the same AI when both are proven to run one
 * family (agy on claude-* and the claude CLI). A multi-model CLI's default proves no family, so a panel that declares
 * no model is judged as before, by CLI name.
 */
import { modelUsed } from "../agents/dead-models.js";
import { agentFamily, effectiveFamily, modelFamily } from "./model-family.js";

/** HU-6104: two families, both known and different: agy on Gemini and agy on Claude are two AIs on one CLI. */
export const twoFamilies = (family, other) => Boolean(family && other && family !== other);

/** HU-6104: the family of the model the agent runs: a pin of another family or retired is dropped, and its default runs. */
export const runningFamily = (provider, model = null) => effectiveFamily(provider, modelUsed(provider, model));

/**
 * The model an agent compared against runs: a recorded run ({ran: true}) on the one it ran, retired since or not (codex on
 * #6178: kj still saw it do the work); any other as modelUsed passes it on today.
 */
const modelOf = (agent) => (agent.ran ? agent.model ?? null : modelUsed(agent.provider, agent.model));

const provenBy = (provider, runs) => agentFamily(provider) ?? (runs ? modelFamily(runs) : null);

/** The family a single-family CLI or a declared model it can run proves; a multi-model CLI's default proves none. */
export const provenFamily = (provider, model) => provenBy(provider, modelUsed(provider, model));

/** provenFamily of an agent compared against ({provider, model, ran}), a recorded run on the model it ran. */
export const agentProvenFamily = (agent) => provenBy(agent.provider, modelOf(agent));

/** True when `provider` on `model` is `agent`'s CLI and not proven another AI by two known, different families. */
export const sameCli = (provider, model, agent) => provider === agent.provider
  && !twoFamilies(runningFamily(provider, model), effectiveFamily(agent.provider, modelOf(agent)));

/**
 * What `provider` on `model` repeats of `agents` ({provider, model, as, ran}), the first agent it repeats: "<family> family
 * of the <as>" when both are proven to run that family (a single-family CLI's own name already says it), "<as>" when it is
 * that agent's CLI (sameCli), null when it repeats none.
 */
export function repeatedAi(provider, model, agents) {
  const family = provenFamily(provider, model);
  for (const agent of agents) {
    const byName = provider === agent.provider && agentFamily(provider);
    if (family && !byName && agentProvenFamily(agent) === family) return `${family} family of the ${agent.as}`;
    if (sameCli(provider, model, agent)) return agent.as;
  }
  return null;
}
