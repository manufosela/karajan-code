// HU-5415 (ADR 0074): the models each agent offers today against kj's tables: a newer model of a
// family kj uses is a proposal, a table model no longer offered is retired. It never writes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { resolveBin } from "../agents/resolve-bin.js";
import { getDefaultModelTiers, overlayTable, REVIEWER_MODEL_BY_TIER } from "../utils/model-selector.js";

// The aliases claude's CLI takes: one a person pins is not retired. kj has no list of Claude's models to compare with, so
// the ids of its table (CLAUDE_NEWEST, updated by hand) are neither proposed nor retired (HU-6328).
export const CLAUDE_ALIASES = ["haiku", "sonnet", "opus"];

export function readCodexModels(env = process.env) {
  const file = join(env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json");
  const { models } = JSON.parse(readFileSync(file, "utf8"));
  return models.filter((m) => m.visibility === "list").map((m) => m.slug);
}

/** `agy models` prints `<id>\t<label>` lines on stdout ("Fetching..." goes to stderr). */
export const parseAgyModels = (stdout) => stdout.split("\n").map((line) => line.split("\t")[0].trim()).filter(Boolean);
const readAgyModels = () => parseAgyModels(execFileSync(resolveBin("agy"), ["models"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 })); // HU-5437: a stalled agy is a note, never a hung kj

/** Runs a reader; a missing or failing CLI gives an empty list and a note. */
function offered(agent, reader) {
  try { return { models: reader(), note: null }; } catch (error) {
    return { models: [], note: `${agent}: could not list its models (${error.message.split("\n")[0]})` };
  }
}

/** Every model kj's tables name for a provider, without repeats. */
export function tableModels(provider, tables = [getDefaultModelTiers(), REVIEWER_MODEL_BY_TIER]) {
  return [...new Set(tables.flatMap((t) => Object.values(t[provider] ?? {})).filter(Boolean))];
}

const parseGpt = (id) => /^gpt-(\d+(?:\.\d+)*)-([a-z0-9-]+)$/.exec(id)?.slice(1) ?? [];
// Numeric per segment: 6 < 6.1 < 6.2 < 6.10.
const compareVersions = (a, b) => a.localeCompare(b, "en", { numeric: true });

/** The highest offered model of the same family, newer than `current` and unused by its role's table. */
function newerOf(current, offeredModels, used) {
  const [version, family] = parseGpt(current);
  const newer = offeredModels.map(parseGpt).filter(([v, f]) => f && f === family && compareVersions(v, version) > 0);
  const best = newer.filter(([v, f]) => !used.includes(`gpt-${v}-${f}`)).toSorted(([a], [b]) => compareVersions(b, a))[0];
  return best ? `gpt-${best[0]}-${best[1]}` : null;
}

/** Proposals per role, each against that role's own models, and retired models of one agent ({ role: [models] }). */
export function compareAgent(agent, offeredModels, usedByRole) {
  const used = [...new Set(Object.values(usedByRole).flat())];
  const proposals = Object.entries(usedByRole)
    .flatMap(([role, models]) => models.map((current) => ({ agent, role, current, proposed: newerOf(current, offeredModels, models) })))
    .filter((p) => p.proposed);
  const retired = used.filter((model) => !offeredModels.includes(model)).map((model) => ({ agent, model }));
  return { proposals, retired };
}

const DEFAULT_READERS = { codex: () => readCodexModels(), agy: readAgyModels, claude: () => CLAUDE_ALIASES };
// HU-5436: the coder takes the per-level tiers, the reviewer the per-card-tier table.
// HU-5451: overlaid with the config's model_routing.by_provider and reviewer_model_by_tier.
export const effectiveRoleTables = (config = {}) => ({
  coder: overlayTable(getDefaultModelTiers(), config.model_routing?.by_provider),
  reviewer: overlayTable(REVIEWER_MODEL_BY_TIER, config.reviewer_model_by_tier),
});
const defaultRoleTables = () => effectiveRoleTables();
const usedByRole = (agent, tables) => Object.fromEntries(Object.entries(tables).map(([role, table]) => [role, tableModels(agent, [table])]));

/** The radar's result: { agents, proposals, retired, notes }; `tables` maps each role to its table. */
export function modelRadar({ readers = DEFAULT_READERS, tables = defaultRoleTables() } = {}) {
  const result = { agents: {}, proposals: [], retired: [], notes: [] };
  for (const [agent, reader] of Object.entries(readers)) {
    const { models, note } = offered(agent, reader);
    result.agents[agent] = models;
    if (note) result.notes.push(note);
    const used = agent === "claude" || note ? {} : usedByRole(agent, tables);
    const { proposals, retired } = compareAgent(agent, models, used);
    result.proposals.push(...proposals);
    result.retired.push(...retired);
  }
  return result;
}
