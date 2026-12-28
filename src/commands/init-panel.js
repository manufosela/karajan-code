/**
 * HU-5945 (ADR 0090): the panel kj init configures. Every role has a mandatory backup; a backup that repeats another
 * AI of the same step (the coder for the reviewer and the tester, the reviewer or the host for Solomon) is allowed,
 * said, and marks the verdict as the same AI. One agent for every role is accepted with a warning.
 */
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { repeatedAi } from "../config/same-ai.js";
import { pickThirdParty } from "../review/solomon-arbitration.js";
import { getDefaultModelTiers } from "../utils/model-selector.js";

export const DEFAULT_MAX_WAIT_HOURS = 12;

/**
 * The installed agents a backup would repeat another AI of its step with, each with why (the first agent it repeats).
 * HU-6163: by its CLI or the model family it runs, as in the review; a backup runs its own default (setBackup saves
 * no model), so the host, whose model kj never sees, is told by its CLI.
 */
const biasMap = (available, agents) => new Map(available.flatMap(({ name }) => {
  const reason = repeatedAi(name, null, agents);
  return reason ? [[name, reason]] : [];
}));

/** A tester the config refuses is an installed agent that is not the coder: Solomon's, else one that is not the reviewer, else any. */
function independentTester({ available, coder, reviewer, solomon }) {
  if (solomon && solomon !== coder) return solomon;
  const others = available.filter((a) => a.available !== false && a.name !== coder).map((a) => a.name);
  const tester = others.find((name) => name !== reviewer) ?? others[0];
  if (!tester) throw new Error(`kj init: no agent can write the tests: install an agent other than the coder (${coder})`);
  return tester;
}

/**
 * The five roles that need a backup, each on the agent its own command runs it on (kj test's tester through
 * resolveTester, kj solomon's arbiter through pickThirdParty over the agents installed here) and the agents whose
 * backup would be the same AI as another of its step. A role no independent agent runs falls back to the reviewer.
 */
export async function panelRoles(config, available, host) {
  const [coderRole, reviewerRole] = [resolveRole(config, "coder"), resolveRole(config, "reviewer")];
  const [coder, reviewer] = [coderRole.provider, reviewerRole.provider];
  const solomon = (await pickThirdParty({ config, hostAgent: host, reviewers: [reviewer], detectAgents: async () => available })) ?? reviewer;
  const tester = resolveTester(config).provider ?? independentTester({ available, coder, reviewer, solomon });
  const role = (key, primary, agents = []) => ({ key, primary, bias: biasMap(available, agents) });
  const [asCoder, asReviewer, asHost] = [{ ...coderRole, as: "coder" }, { ...reviewerRole, as: "reviewer" }, { provider: host, model: null, as: "host" }];
  return [
    role("coder", coder),
    role("reviewer", reviewer, [asCoder, asHost]),
    role("planner", resolveRole(config, "planner").provider ?? coder),
    role("tester", tester, [asCoder]),
    role("solomon", solomon, [asReviewer, asHost]),
  ];
}

/** The first installed agent that is not the role's own and repeats no other AI of its step; else the first other one. */
export function proposeBackup(role, available) {
  const others = available.filter((a) => a.name !== role.primary);
  return (others.find((a) => !role.bias.has(a.name)) ?? others[0])?.name ?? null;
}

/** The agents a role's backup can be: independent ones first, the ones that repeat another AI labelled as such. Never its own, never none. */
export function backupOptions(role, available) {
  const options = available.filter((a) => a.name !== role.primary).map((a) => {
    const bias = role.bias.get(a.name);
    const label = bias ? `${a.name} (also the ${bias}: its verdicts are marked as the same AI)` : a.name;
    return { label, value: a.name, available: true, bias: Boolean(bias) };
  });
  return [...options.filter((o) => !o.bias), ...options.filter((o) => o.bias)].map(({ label, value, available: ok }) => ({ label, value, available: ok }));
}

/** Saves a role's backup and says it; a backup that repeats another AI of its step is warned. */
export function setBackup(config, role, provider, maxHours, logger) {
  config.roles[role.key] = config.roles[role.key] || {};
  config.roles[role.key].fallback = { provider, max_wait_hours: maxHours };
  logger.info(`    -> ${role.key}: ${role.primary} → ${provider} (after ${maxHours}h)`);
  const bias = role.bias.get(provider);
  if (bias) logger.warn(`⚠ the ${role.key} backup ${provider} is also the ${bias}: its verdicts and contracts are marked as the same AI`);
}

/**
 * What the panel shows is what is saved: a role whose config does not resolve to the agent shown (a tester the config
 * refuses, a Solomon that inherits the coder) is pinned to it in roles.<role>.provider.
 */
export function pinPrimaries(config, roles) {
  config.roles = config.roles || {};
  const coder = resolveRole(config, "coder").provider;
  for (const role of roles) {
    const resolved = resolveRole(config, role.key);
    const refusedTester = role.key === "tester" && Boolean(resolved.refused) && role.primary !== coder; // never pinned onto the coder
    // the planner follows the coder: its shown agent is derived, so an empty provider key is dropped, not pinned
    if (role.key === "planner" && config.roles.planner?.provider === null) delete config.roles.planner.provider;
    if (resolved.provider === role.primary || (!resolved.provider && !refusedTester)) continue;
    config.roles[role.key] = { ...config.roles[role.key], provider: role.primary };
  }
}

/** The backup proposed for a role; a role no other agent can back up is refused, naming it. */
function requireBackup(role, available) {
  const backup = proposeBackup(role, available);
  if (!backup) throw new Error(`kj init: the ${role.key} has no backup: every role needs one, install an agent other than ${role.primary}`);
  return backup;
}

/** One line per role with its agent and its backup; a backup that repeats another AI of its step is marked. */
export function panelLines(roles, available) {
  return roles.map((role) => {
    const backup = requireBackup(role, available);
    const bias = role.bias.get(backup);
    const mark = bias ? ` (same AI as the ${bias})` : "";
    return `  ${role.key}: ${role.primary} → ${backup}${mark}`;
  });
}

/** One default proposal for every role: an independent backup each, or a marked one when no other agent is left. */
export function proposePanel(config, roles, available, logger) {
  for (const role of roles) requireBackup(role, available);
  pinPrimaries(config, roles);
  for (const role of roles) setBackup(config, role, requireBackup(role, available), DEFAULT_MAX_WAIT_HOURS, logger);
}

/** The whole text as a finite number of hours of 0 or more (0 is kept); null when it is anything else. */
function parseWaitHours(text) {
  const trimmed = String(text ?? "").trim();
  if (trimmed === "") return null;
  const hours = Number(trimmed);
  return Number.isFinite(hours) && hours >= 0 ? hours : null;
}

const MAX_WAIT_ATTEMPTS = 3;
const WAIT_RULE = "the wait must be a number of hours, 0 or more";

/** Asks the wait before falling back; an invalid answer is said, and after 3 of them kj stops with nothing saved. */
async function askMaxWait(wizard, logger) {
  for (let attempt = 0; attempt < MAX_WAIT_ATTEMPTS; attempt++) {
    const hours = parseWaitHours(await wizard.input("  Max wait before falling back (hours):", String(DEFAULT_MAX_WAIT_HOURS)));
    if (hours !== null) return hours;
    logger.warn(`  Invalid answer: ${WAIT_RULE}.`);
  }
  throw new Error(`kj init: ${WAIT_RULE}`);
}

/** The user's own choice of backup for every role: each one is mandatory, and kj refuses a role left without one. */
export async function askBackups(wizard, available, config, roles, logger) {
  const maxHours = await askMaxWait(wizard, logger);
  pinPrimaries(config, roles);
  for (const role of roles) {
    const choice = await wizard.select(`  Fallback for ${role.key} when ${role.primary} runs out of credits:`, backupOptions(role, available));
    if (!choice || choice === "__none__") throw new Error(`kj init: the ${role.key} has no backup: every role needs one, choose an agent other than ${role.primary}`);
    setBackup(config, role, choice, maxHours, logger);
  }
}

/** A reviewer model of the agent, one kj knows for it and different from the coder's on a standard card (medium); null when there is none. */
function reviewerModel(agent) {
  const tiers = getDefaultModelTiers()[agent] ?? {};
  return [tiers.complex, tiers.simple].find((model) => model && model !== tiers.medium) ?? null;
}

/** A re-run with one agent: no role keeps a provider, model or backup that belongs to another agent, so each resolves to the installed one. */
function dropOtherAgents(config, only) {
  for (const [key, role] of Object.entries(config.roles ?? {})) {
    if (!role || typeof role !== "object") continue;
    // the role's own agent: its provider, else the one its model's prefix names (codex/gpt-5.4), as resolveRole reads it
    const owner = role.provider ?? (role.model ? resolveRole({ roles: { [key]: { model: role.model } } }, key).provider : null);
    if (owner && owner !== only) { delete role.provider; delete role.model; }
    delete role.fallback; // a role's own agent is never its backup, so none survives with one agent
  }
}

/** One agent for every role: allowed, never silent. Its verdicts, contracts and rulings are marked as the same AI. */
export function applySingleAgent(config, only, logger) {
  config.panel = { ...config.panel, single_agent: true };
  dropOtherAgents(config, only);
  const model = reviewerModel(only);
  if (model) {
    config.roles = config.roles || {};
    config.roles.reviewer = { ...config.roles.reviewer, model };
  }
  logger.warn(`⚠ Only ${only} is installed: it will write the code, review it, write the tests and arbitrate, each role in its own context.`);
  logger.warn(`  Verdicts, contracts and rulings are marked as the same AI (${only}). Install a second agent CLI (codex, agy, opencode...) for an independent review, then run kj init again.`);
}

/** Without a terminal: the host agent, else the default one if installed, else the first installed; the reviewer is another one when there is another. */
function pickNonInteractive(config, available, host) {
  const names = available.map((a) => a.name);
  const coder = [host, config.coder].find((name) => names.includes(name)) ?? names[0];
  const reviewer = [config.reviewer, ...names].find((name) => names.includes(name) && name !== coder) ?? coder;
  return { coder, reviewer };
}

/**
 * HU-6240: no terminal and no config yet, the panel the wizard proposes is saved as it is: one agent gets the
 * single-agent panel, two or more get the proposal with a backup for every role, said as the wizard says it.
 */
export async function applyDefaultPanel(config, available, host, logger) {
  const { coder, reviewer } = pickNonInteractive(config, available, host);
  config.coder = coder;
  config.reviewer = reviewer;
  config.roles = config.roles || {};
  config.roles.coder = { ...config.roles.coder, provider: coder };
  config.roles.reviewer = { ...config.roles.reviewer, provider: reviewer };
  if (available.length < 2) return applySingleAgent(config, coder, logger);
  clearSingleAgent(config);
  const roles = await panelRoles(config, available, host);
  logger.info("Proposed panel (agent → backup):");
  for (const line of panelLines(roles, available)) logger.info(line);
  proposePanel(config, roles, available, logger);
}

/** HU-6240: a config kept as it is whose tester is the coder or resolves to no agent is said once, with the command that fixes it. */
export function warnRefusedTester(config, logger) {
  const { refused } = resolveTester(config);
  if (!refused) return false;
  logger.warn(`⚠ kj test cannot find a tester: ${refused}. Run kj init in a terminal and answer yes to "Reconfigure?" to choose the panel.`);
  return true;
}

/** A re-run with two or more agents leaves single-agent mode. */
export function clearSingleAgent(config) {
  if (config.panel) delete config.panel.single_agent;
}
