/**
 * HU-6020: the Gemini CLI is retired; agy (Antigravity) is its successor. Whatever a config
 * still gives to gemini runs on agy with agy's default model, and kj names each key to change
 * once: a role's provider, every fallback of its chain, a role's model in "gemini/<model>"
 * form (resolveRole reads it as provider gemini when the role has none), the legacy
 * coder/reviewer keys and the legacy fallback agents.
 */
import { CODER_INHERITED_ROLES, isModelCompatible, resolveRole } from "./role-resolver.js";

const RETIRED = "gemini";
const REPLACEMENT = "agy";
const LEGACY_KEYS = [[null, "coder"], [null, "reviewer"], ["coder_options", "fallback_coder"], ["reviewer_options", "fallback_reviewer"]];
/** The shared legacy model pins and the roles that read each: resolveRole falls back to them when a role pins no model of its own. */
const SHARED_PINS = [["coder_options", ["coder", ...CODER_INHERITED_ROLES]], ["reviewer_options", ["reviewer"]]];

/** The key that names gemini: the provider, or for a role with none, a "gemini/<model>" model (a fallback without one ends its chain). */
function retiredKey(holder, isRole) {
  if (holder.provider === RETIRED) return "provider";
  const prefix = typeof holder.model === "string" && holder.model.includes("/") ? holder.model.split("/")[0].toLowerCase() : null;
  return isRole && !holder.provider && prefix === RETIRED ? "model" : null;
}

/** Moves a role or fallback, and the rest of its fallback chain, to agy; returns the keys that named gemini. */
function migrateChain(holder, path, isRole = true) {
  if (!holder || typeof holder !== "object") return [];
  const key = retiredKey(holder, isRole);
  if (key) {
    holder.provider = REPLACEMENT;
    holder.model = null; // a model of the retired CLI means nothing to agy: its default applies
  }
  return [...(key ? [`${path}.${key}`] : []), ...migrateChain(holder.fallback, `${path}.fallback`, false)];
}

/** How the coder, the reviewer and every role that inherits from the coder resolve, read before any key moves. */
function snapshotRoles(config) {
  return ["coder", "reviewer", ...CODER_INHERITED_ROLES].map((role) => [role, resolveRole(config, role)]);
}

/**
 * Drops a shared pin when agy could take it and a role that reads it ran on gemini: once that role's model is gone,
 * resolveRole would hand the pin to agy. A pin agy cannot take is dropped by resolveRole itself; the roles that ran
 * on another agent get the pin back in reconcileRoles.
 */
function dropSharedPins(config, snapshot) {
  const before = new Map(snapshot);
  for (const [section, readers] of SHARED_PINS) {
    const pin = config?.[section]?.model;
    if (!pin || !isModelCompatible(REPLACEMENT, pin)) continue;
    if (readers.some((role) => before.get(role)?.provider === RETIRED)) config[section].model = null;
  }
}

/**
 * Writes into roles.<role> the provider, and the model when there is one, that reproduce how a role resolved before the
 * migration, for every role that ran on another agent than gemini and resolves differently now (a dropped legacy pin or a
 * moved coder it inherited). A role that ran on gemini is left on agy with agy's default model.
 */
function reconcileRoles(config, snapshot) {
  for (const [role, before] of snapshot) {
    if (before.provider === RETIRED) {
      const own = config.roles?.[role];
      if (own && typeof own === "object" && own.model) own.model = null; // a gemini model means nothing to agy
      continue;
    }
    if (!before.provider) continue;
    const after = resolveRole(config, role);
    if (after.provider === before.provider && after.model === before.model) continue;
    config.roles ??= {};
    config.roles[role] ??= {};
    const roleConfig = config.roles[role];
    if (typeof roleConfig !== "object") continue;
    roleConfig.provider = before.provider;
    if (before.model && !before.model.toLowerCase().startsWith(`${RETIRED}/`)) roleConfig.model = before.model;
  }
}

/** The keys of `config` that still name gemini, moved to agy in place. */
function migrateRetiredAgents(config) {
  if (!config || typeof config !== "object") return [];
  const snapshot = snapshotRoles(config); // before any key moves
  dropSharedPins(config, snapshot);
  const keys = Object.entries(config?.roles ?? {}).flatMap(([role, roleConfig]) => migrateChain(roleConfig, `roles.${role}`));
  for (const [section, key] of LEGACY_KEYS) {
    const parent = section ? config?.[section] : config;
    if (parent?.[key] !== RETIRED) continue;
    parent[key] = REPLACEMENT;
    keys.push(section ? `${section}.${key}` : key);
  }
  reconcileRoles(config, snapshot);
  return keys;
}

const announced = new Set();

/** Migrates, and tells once per key and process that the Gemini CLI is retired and which keys to change. */
export function migrateAndAnnounce(config) {
  const keys = migrateRetiredAgents(config);
  const fresh = keys.filter((key) => !announced.has(key));
  if (fresh.length > 0) {
    for (const key of fresh) announced.add(key);
    // eslint-disable-next-line no-console -- the config loads before any logger exists (as home-migration)
    console.warn(`The Gemini CLI is retired: kj runs on agy (Antigravity), with agy's default model, what your config still gives to gemini. Change these keys: ${fresh.join(", ")}`);
  }
}
