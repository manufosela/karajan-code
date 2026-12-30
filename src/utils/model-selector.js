import { CLAUDE_NEWEST } from "../models/claude-newest.js";

// KJC-TSK-0699: the ONE table of default models per provider and level (the HU
// router reads it too). claude takes the full ids of CLAUDE_NEWEST: its CLI
// aliases do not always follow the newest version (HU-6328). codex, verified
// 2026-10-16, takes the models its CLI lists
// (models_cache.json: luna fast, terra balanced, sol the most capable). null
// leaves the CLI's own default where no id could be verified: aider and
// opencode run on each user's providers, agy takes its model from the config,
// qwen no longer serves individuals, copilot publishes no list.
const NO_MODEL = { trivial: null, simple: null, medium: null, complex: null };
const DEFAULT_MODEL_TIERS = {
  claude: { trivial: CLAUDE_NEWEST.haiku, simple: CLAUDE_NEWEST.haiku, medium: CLAUDE_NEWEST.sonnet, complex: CLAUDE_NEWEST.opus },
  codex: { trivial: "gpt-6-luna", simple: "gpt-6-luna", medium: "gpt-6.1-terra", complex: "gpt-6.2-sol" },
  agy: NO_MODEL,
  qwen: NO_MODEL,
  copilot: NO_MODEL,
  opencode: NO_MODEL,
  aider: NO_MODEL
};

/** HU-6328: the model kj passes to an agent when nobody declares one; null leaves the CLI's own default. */
export const agentDefaultModel = (provider) => (provider === "claude" ? CLAUDE_NEWEST.opus : null);

// HU-5414: the reviewer's model by the CARD tier (kj hu add --tier), not by level.
export const REVIEWER_MODEL_BY_TIER = {
  codex: { trivial: "gpt-6.1-terra", standard: "gpt-6.1-terra", deep: "gpt-6.2-sol" }
};

/** A table with each provider's levels overlaid by `overlay` (a config's per-provider map). */
export function overlayTable(base, overlay = {}) {
  const table = structuredClone(base);
  for (const [provider, levels] of Object.entries(overlay ?? {})) table[provider] = { ...table[provider], ...levels };
  return table;
}

/** HU-5451: the reviewer model a card tier maps to for a provider (config's reviewer_model_by_tier first), or null. */
export function reviewerModelForTier({ provider, tier, byTier = {} }) {
  return overlayTable(REVIEWER_MODEL_BY_TIER, byTier)[provider]?.[tier] ?? null;
}

const DEFAULT_ROLE_OVERRIDES = {
  reviewer: { trivial: "medium", simple: "medium" },
  triage: { medium: "simple", complex: "simple" }
};

const VALID_LEVELS = new Set(["trivial", "simple", "medium", "complex"]);

/**
 * KJC-TSK-0699 (MR-B): named profiles over the levels, so the user talks of
 * profiles, not model ids. Resolution: flag > roles.<role>.model > profile >
 * the CLI's own default. The reviewer keeps its floor (never below medium).
 */
export const MODEL_PROFILES = { frugal: "trivial", standard: "medium", deep: "complex" };
const CODER_PROVIDER_ROLES = new Set(["planner", "refactorer", "solomon", "researcher", "tester", "security", "impeccable", "triage", "discover", "architect", "audit"]);

/** Fills the model of every role that has none yet; returns what it set. */
export function applyModelProfile(config, profile) {
  const level = MODEL_PROFILES[profile];
  if (!level) throw new Error(`model profile "${profile}" does not exist: use one of ${Object.keys(MODEL_PROFILES).join(", ")}`);
  const coderProvider = config.roles?.coder?.provider || config.coder || null;
  const set = {};
  for (const [role, entry] of Object.entries(config.roles ?? {})) {
    if (entry?.model) continue;
    const provider = entry?.provider || (role === "reviewer" ? config.reviewer : null) || (CODER_PROVIDER_ROLES.has(role) || role === "coder" ? coderProvider : null);
    const model = resolveModelForRole({ role, provider, level });
    // A new object: the entry may be shared with the shipped defaults.
    if (!model) continue;
    set[role] = model;
    config.roles[role] = { ...entry, model };
  }
  return set;
}

/** The line kj config prints about the effective profile. */
export function formatModelProfile(config) {
  const profile = config?.model_profile;
  if (!profile) return "Model profile: none (each CLI uses its own default model)";
  return `Model profile: ${profile} (${MODEL_PROFILES[profile]} models; reviewer never below standard)`;
}

export function getDefaultModelTiers() {
  return structuredClone(DEFAULT_MODEL_TIERS);
}

export function getDefaultRoleOverrides() {
  return structuredClone(DEFAULT_ROLE_OVERRIDES);
}

export function resolveModelForRole({ role, provider, level, tierMap, roleOverrides }) {
  if (!provider || !level || !VALID_LEVELS.has(level)) return null;

  const tiers = tierMap || DEFAULT_MODEL_TIERS;
  const providerTiers = tiers[provider];
  if (!providerTiers) return null;

  const overrides = roleOverrides || DEFAULT_ROLE_OVERRIDES;
  const roleOvr = overrides[role];

  let effectiveLevel = level;
  if (roleOvr?.[level]) {
    const mappedLevel = roleOvr[level];
    if (VALID_LEVELS.has(mappedLevel)) {
      effectiveLevel = mappedLevel;
    }
  }

  return providerTiers[effectiveLevel] || null;
}

export function selectModelsForRoles({ level, config, roles }) {
  if (!level || !VALID_LEVELS.has(level)) {
    return { modelOverrides: {}, reasoning: "No valid triage level provided" };
  }

  const modelSelection = config?.model_selection || {};
  const userTiers = modelSelection.tiers || {};
  const userRoleOverrides = modelSelection.role_overrides || {};

  const mergedTiers = { ...getDefaultModelTiers() };
  for (const [provider, levels] of Object.entries(userTiers)) {
    mergedTiers[provider] = { ...mergedTiers[provider], ...levels };
  }

  const mergedRoleOverrides = { ...getDefaultRoleOverrides() };
  for (const [role, levels] of Object.entries(userRoleOverrides)) {
    mergedRoleOverrides[role] = { ...mergedRoleOverrides[role], ...levels };
  }

  const allRoles = roles || Object.keys(config?.roles || {});
  const modelOverrides = {};
  const details = [];

  for (const role of allRoles) {
    const roleConfig = config?.roles?.[role];
    if (!roleConfig) continue;

    if (roleConfig.model) {
      details.push(`${role}: skipped (explicit model "${roleConfig.model}")`);
      continue;
    }

    if (roleConfig.disabled) {
      details.push(`${role}: skipped (disabled)`);
      continue;
    }

    const provider = roleConfig.provider;
    if (!provider) {
      details.push(`${role}: skipped (no provider)`);
      continue;
    }

    const model = resolveModelForRole({
      role,
      provider,
      level,
      tierMap: mergedTiers,
      roleOverrides: mergedRoleOverrides
    });

    if (model) {
      modelOverrides[role] = model;
      details.push(`${role}: ${model} (level=${level}, provider=${provider})`);
    } else {
      details.push(`${role}: no model for provider "${provider}"`);
    }
  }

  return {
    modelOverrides,
    reasoning: `Smart model selection (level=${level}): ${details.join("; ")}`
  };
}
