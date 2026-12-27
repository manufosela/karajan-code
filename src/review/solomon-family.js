/**
 * HU-6163: Solomon is judged by the model family it runs, not only by its CLI's name (the reviewer is since HU-6104).
 * One CLI is one AI unless the models both run are of two known, different families (agy on Gemini and agy on Claude are
 * two AIs); the host is always told by its CLI, as kj never sees the model it runs. Another CLI is the same AI when the
 * model it is declared to run proves the family of an agent of the loop (agy on claude-* for a claude host): it may still
 * arbitrate, last, said and marked. A multi-model CLI's default proves no family here, so a panel that declares no
 * model is judged as before, by CLI name.
 */
import { withRoleModel } from "../brain/role-fallback-chain.js";
import { resolveRole } from "../config/role-resolver.js";
import { provenFamily, runningFamily, sameCli } from "../config/same-ai.js";

const HOST = "the brain (host)";
const REVIEWER = "a reviewer of the loop";

/** The model `provider` runs as the first of `roles` whose agent it is; null when it is none's (a stand-in, on its own default). */
function loopModel(config, provider, roles) {
  for (const role of roles) {
    const runs = resolveRole(config, role);
    if (runs.provider === provider) return runs.model ?? null;
  }
  return null;
}

/**
 * A side of the loop: `{provider, role}`, judged by its own role's model (codex on #6178: an agy coder on Claude disputing a
 * test is never read as the agy reviewer on Gemini), or a bare CLI name, which runs the reviewer's model, else the coder's.
 */
const sideModel = (config, side) => (typeof side === "string" ? loopModel(config, side, ["reviewer", "coder"]) : loopModel(config, side.provider, [side.role]));

/** A side's CLI, given by name or as `{provider, role}`. */
export const sideName = (side) => (typeof side === "string" ? side : side.provider);

/** The agents of the loop Solomon must not repeat: the brain and each side of the dispute, with the model each runs. */
export const loopAgents = (config, { hostAgent, reviewers }) => [
  { provider: hostAgent, model: null, as: HOST },
  ...reviewers.map((side) => ({ provider: sideName(side), model: sideModel(config, side), as: REVIEWER })),
];

/** True when `provider` on `model` is the loop agent's CLI (sameCli); the host's, by its CLI alone. */
const loopCli = (provider, model, agent) => (agent.as === HOST ? provider === agent.provider : sameCli(provider, model, agent));

const joined = (agents) => [...new Set(agents.map((a) => a.as))].join(" and ");

/**
 * What `provider`, running `model`, repeats of the loop: `{barred}` (one of its CLIs: the first, the host before a reviewer, as
 * before HU-6163), `{family}` (another CLI of its family), or `{}`.
 */
export function repeatOf(provider, model, loop) {
  const barred = loop.find((agent) => loopCli(provider, model, agent));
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
