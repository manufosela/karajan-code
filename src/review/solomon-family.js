/**
 * HU-6163: Solomon is judged by the model family it runs, not only by its CLI's name (the reviewer is since HU-6104).
 * One CLI is one AI unless the models both run are of two known, different families (agy on Gemini and agy on Claude are
 * two AIs); the host is always told by its CLI, as kj never sees the model it runs. Another CLI is the same AI when the
 * model it is declared to run proves the family of an agent of the loop (agy on claude-* for a claude host): it may still
 * arbitrate, last, said and marked. A multi-model CLI's default proves no family here, so a panel that declares no
 * model is judged as before, by CLI name.
 */
import { modelUsed } from "../agents/dead-models.js";
import { withRoleModel } from "../brain/role-fallback-chain.js";
import { agentFamily, modelFamily, resolveRole } from "../config/role-resolver.js";
import { runningFamily } from "./reviewer-backups.js";

const HOST = "the brain (host)";
const REVIEWER = "a reviewer of the loop";

/** The model a reviewer of the loop runs: the reviewer role's, else the coder's (a test dispute's side is the coder). */
function loopModel(config, provider) {
  for (const role of ["reviewer", "coder"]) {
    const runs = resolveRole(config, role);
    if (runs.provider === provider) return runs.model ?? null;
  }
  return null;
}

/** The agents of the loop Solomon must not repeat: the brain and each reviewer, with the model each runs. */
export const loopAgents = (config, { hostAgent, reviewers }) => [
  { provider: hostAgent, model: null, as: HOST },
  ...reviewers.map((provider) => ({ provider, model: loopModel(config, provider), as: REVIEWER })),
];

/** The family a single-family CLI or a declared model it can run proves; a multi-model CLI's default proves none. */
function provenFamily(provider, model) {
  const runs = modelUsed(provider, model);
  return agentFamily(provider) ?? (runs ? modelFamily(runs) : null);
}

const twoFamilies = (family, other) => Boolean(family && other && family !== other);

/** True when `provider` on `model` is the loop agent's CLI and not proven another AI by two known, different families. */
const sameCli = (provider, model, agent) => provider === agent.provider
  && (agent.as === HOST || !twoFamilies(runningFamily(provider, model), runningFamily(agent.provider, agent.model)));

const joined = (agents) => [...new Set(agents.map((a) => a.as))].join(" and ");

/**
 * What `provider`, running `model`, repeats of the loop: `{barred}` (one of its CLIs: the first, the host before a reviewer, as
 * before HU-6163), `{family}` (another CLI of its family), or `{}`.
 */
export function repeatOf(provider, model, loop) {
  const barred = loop.find((agent) => sameCli(provider, model, agent));
  if (barred) return { barred: barred.as };
  const family = provenFamily(provider, model);
  const same = family ? loop.filter((agent) => provenFamily(agent.provider, agent.model) === family) : [];
  return same.length ? { family: `the ${family} family of ${joined(same)}` } : {};
}

/** The same-AI mark of what an arbiter repeats, or null when it repeats nothing. */
export function repeatMark(provider, repeat) {
  const what = repeat.barred ?? repeat.family;
  return what ? `${provider} is also ${what}` : null;
}

/** The config an arbiter runs with: the declared Solomon's as it is; any other agent on its own default, never the declared model. */
export const arbiterConfig = (config, provider) =>
  (provider === resolveRole(config, "solomon").provider ? config : withRoleModel(config, "solomon", provider, null));

const arbiterModel = (config, provider) => resolveRole(arbiterConfig(config, provider), "solomon").model;

/** What the arbiter `provider` repeats of the loop, judged by the model it runs. */
export const arbiterRepeat = (config, provider, { hostAgent, reviewers }) =>
  repeatOf(provider, arbiterModel(config, provider), loopAgents(config, { hostAgent, reviewers }));

/** The candidates that repeat no AI of the loop, the declared Solomon first; one repeating a family yields only to a known other family. */
function ranked(rated, configured) {
  const [clean, repeating] = [rated.filter((c) => !c.repeat.family), rated.filter((c) => c.repeat.family)];
  const declared = rated.find((c) => c.name === configured);
  const others = (list) => list.filter((c) => c !== declared);
  if (!declared) return [...clean, ...repeating];
  if (!declared.repeat.family) return [declared, ...others(clean), ...repeating];
  return [...clean.filter((c) => c.known), declared, ...clean.filter((c) => !c.known), ...others(repeating)];
}

/**
 * The installed agents that can arbitrate, best first: those that repeat no AI of the loop (the declared Solomon first, then
 * in their order), then those that repeat only a family of it (it arbitrates, marked). A declared Solomon that repeats a family
 * yields to an agent of another known family, not to one whose family nobody knows. Never one of a loop agent's CLIs.
 */
export function arbiterCandidates(config, { hostAgent, reviewers, installed }) {
  const rated = installed.map((name) => ({
    name,
    repeat: arbiterRepeat(config, name, { hostAgent, reviewers }),
    known: Boolean(runningFamily(name, arbiterModel(config, name))),
  })).filter((c) => !c.repeat.barred);
  return ranked(rated, config?.roles?.solomon?.provider).map((c) => c.name);
}
