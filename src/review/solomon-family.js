/**
 * HU-6163: Solomon is judged by the model family it runs, not only by its CLI's name (the reviewer is since HU-6104).
 * One CLI is one AI unless the models both run are of two known, different families (agy on Gemini and agy on Claude are
 * two AIs); the host is always told by its CLI, as kj never sees the model it runs, and so is a side whose model kj cannot
 * tell. A reviewer is judged by the model its verdict says it ran (codex on #6178). Another CLI is the same AI when the
 * model it is declared to run proves the family of an agent of the loop (agy on claude-* for a claude host): it may still
 * arbitrate, last, said and marked. A multi-model CLI's default proves no family here, so a panel that declares no
 * model is judged as before, by CLI name.
 */
import { withRoleModel } from "../brain/role-fallback-chain.js";
import { resolveRole } from "../config/role-resolver.js";
import { agentProvenFamily, provenFamily, runningFamily, sameCli } from "../config/same-ai.js";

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

/** A side's CLI, given by name or as an object (`{provider, role}`, `{provider, model, ran}` or `{provider, byCli}`). */
export const sideName = (side) => (typeof side === "string" ? side : side.provider);

/** A side as an agent of the loop: on the model its record says it ran (ran), by its CLI alone (byCli), else as sideModel reads it. */
function sideAgent(config, side) {
  if (side.ran) return { provider: side.provider, model: side.model ?? null, ran: true };
  return side.byCli ? { provider: side.provider, model: null, byCli: true } : { provider: sideName(side), model: sideModel(config, side) };
}

/** The agents of the loop Solomon must not repeat: the brain and each side of the dispute, with the model each runs. */
export const loopAgents = (config, { hostAgent, reviewers }) => [
  { provider: hostAgent, model: null, as: HOST },
  ...reviewers.map((side) => ({ ...sideAgent(config, side), as: REVIEWER })),
];

/** A side of `role`: on the model its record says it ran; else on its role's, when it is the role's CLI; else by its CLI alone. */
function roleSide(config, role, provider, model) {
  if (model !== undefined) return { provider, model, ran: true };
  return provider === resolveRole(config, role).provider ? { provider, role } : { provider, byCli: true };
}

/** The model a verdict says its reviewer ran (null: its default); undefined for one kept before kj kept it, or not a model. */
const recordedModel = ({ model }) => (model === null || typeof model === "string" ? model : undefined);

/** Who reviewed a verdict ({reviewer, model}): its own reviewer, the last batch's, then each batch's of a batched one. */
const reviewersOf = (record) => [record, ...(Array.isArray(record.batchReviewers) ? record.batchReviewers : [])];

/**
 * HU-6163 (codex on #6178): the reviewers of the loop's verdicts, each once, on the model each verdict says it reviewed with,
 * as a backup or a candidate never runs the reviewer role's; a batched one's, every batch's. A verdict kept before kj kept
 * it: as roleSide reads it.
 */
export const reviewSides = (config, records) => [...new Map(records
  .flatMap(reviewersOf)
  .map((record) => roleSide(config, "reviewer", record.reviewer, recordedModel(record)))
  .map((side) => [JSON.stringify(side), side])).values()];

/**
 * HU-6163 (codex on #6178): the coder that disputes a test, on the model its dispute says it ran (a fallback on the coder's
 * CLI is not the coder's model); a dispute kept before kj kept it, as roleSide reads it: a backup on a model kj cannot tell, by its CLI.
 */
export const coderSide = (config, provider, model) => roleSide(config, "coder", provider, recordedModel({ model }));

/** True when `provider` on `model` is the loop agent's CLI (sameCli); the host's, or one kj cannot tell the model of, by its CLI alone. */
const loopCli = (provider, model, agent) => (agent.as === HOST || agent.byCli ? provider === agent.provider : sameCli(provider, model, agent));

const joined = (agents) => [...new Set(agents.map((a) => a.as))].join(" and ");

/**
 * What `provider`, running `model`, repeats of the loop: `{barred}` (one of its CLIs: the first, the host before a reviewer, as
 * before HU-6163), `{family}` (another CLI of its family), or `{}`.
 */
export function repeatOf(provider, model, loop) {
  const barred = loop.find((agent) => loopCli(provider, model, agent));
  if (barred) return { barred: barred.as };
  const family = provenFamily(provider, model);
  const same = family ? loop.filter((agent) => agentProvenFamily(agent) === family) : [];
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
