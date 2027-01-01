// HU-5415 (ADR 0074): the models each agent offers today against kj's tables: a newer model of a
// family kj uses is a proposal, a table model no longer offered is retired. It never writes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { resolveBin } from "../agents/resolve-bin.js";
import { getDefaultModelTiers, overlayTable, REVIEWER_MODEL_BY_TIER } from "../utils/model-selector.js";
import { getKarajanHome } from "../utils/paths.js";
import { offeredIds, readModels, versionOf } from "./claude-probe.js";

// The aliases claude's CLI takes: one a person pins is neither proposed nor retired. kj has no list of the account's Claude
// models: a full id is proposed when the daily probe recorded it as offered (HU-6334), and never retired (HU-6328).
export const CLAUDE_ALIASES = ["haiku", "sonnet", "opus"];

/** The aliases plus the ids the probe's record holds as offered. It only reads: it never calls the claude CLI. */
export const readClaudeModels = (home = getKarajanHome()) => [...CLAUDE_ALIASES, ...offeredIds(readModels(home))];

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

const parseGpt = (id) => {
  const [, version, family] = /^gpt-(\d+(?:\.\d+)*)-([a-z0-9-]+)$/.exec(id) ?? [];
  return version ? { id, family: `gpt-${family}`, version } : null;
};
const parseClaude = (id) => {
  const family = /^claude-[a-z]+(?=-\d)/.exec(id)?.[0];
  const version = family ? versionOf(family, id) : null;
  return version ? { id, family, version: version.join(".") } : null;
};
const parseModel = (id) => parseGpt(id) ?? parseClaude(id);
// Numeric per segment: 6 < 6.1 < 6.2 < 6.10.
const compareVersions = (a, b) => a.localeCompare(b, "en", { numeric: true });
const sameVersion = (a, b) => a?.family === b.family && compareVersions(a.version, b.version) === 0;

/** The highest offered model of the same family, newer than `current` and unused by its role's table. */
function newerOf(current, offeredModels, used) {
  const from = parseModel(current);
  if (!from) return null;
  const taken = used.map(parseModel);
  const newer = offeredModels.map(parseModel)
    .filter((m) => m?.family === from.family && compareVersions(m.version, from.version) > 0 && !taken.some((u) => sameVersion(u, m)));
  return newer.toSorted((a, b) => compareVersions(b.version, a.version))[0]?.id ?? null;
}

/** Proposals per role, each against that role's own models, and retired models of one agent ({ role: [models] }). */
export function compareAgent(agent, offeredModels, usedByRole) {
  const used = [...new Set(Object.values(usedByRole).flat())];
  const proposals = Object.entries(usedByRole)
    .flatMap(([role, models]) => models.map((current) => ({ agent, role, current, proposed: newerOf(current, offeredModels, models) })))
    .filter((p) => p.proposed);
  // The probe only asks for a few ids, so what claude's list lacks is not retired.
  const gone = agent === "claude" ? [] : used.filter((model) => !offeredModels.includes(model));
  const retired = gone.map((model) => ({ agent, model }));
  return { proposals, retired };
}

const DEFAULT_READERS = { codex: () => readCodexModels(), agy: readAgyModels, claude: () => readClaudeModels() };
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
    const used = note ? {} : usedByRole(agent, tables);
    const { proposals, retired } = compareAgent(agent, models, used);
    result.proposals.push(...proposals);
    result.retired.push(...retired);
  }
  return result;
}
