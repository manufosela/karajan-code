/**
 * Role provider/model resolution + config validation.
 *
 * `resolveRole(config, role)` returns `{ provider, model }` for a role
 * given the fully-overridden config, respecting legacy single-provider
 * shortcuts (`coder: "claude"`) and per-role overrides
 * (`roles.coder.provider`). Handles model compatibility (gemini models
 * are dropped from a claude provider, etc.) so the agent subprocess
 * never sees an incompatible `--model` flag.
 *
 * `validateConfig(config, commandName)` is the run-time guard called by
 * every CLI command before spawning agents: it asserts every required
 * role has a provider, otherwise throws with an actionable message
 * ("Set 'roles.planner.provider' or pass '--planner <name>'").
 *
 * Extracted from `src/config.js` in TSK-0332 (Oleada 2 of the v2.7.4
 * audit refactor). Public API: `resolveRole`, `validateConfig`. The
 * inference helpers are internal.
 */
import { agentFamily, isModelCompatible, isMultiProviderHost } from "./model-family.js";
import { sameCli } from "./same-ai.js";

// HU-6163: the family helpers live in model-family.js, a leaf the dead-model store reads; their importers keep this path.
export { agentFamily, effectiveFamily, isModelCompatible, isMultiProviderHost, modelFamily } from "./model-family.js";

// Roles that inherit provider/model from the coder when not explicitly configured
export const CODER_INHERITED_ROLES = new Set([
  "planner", "refactorer", "solomon", "researcher", "security",
  "impeccable", "triage", "discover", "architect", "audit",
  "hu_reviewer", "hu-reviewer",
  "spec_reviewer", "spec-reviewer",
  "translator",
  "card-writer", // HU-5935: writes the card from the person's request
  "commiter", // HU-5936: writes the commit message of a reviewed diff
  "pr-writer", // HU-5937: writes the title and the body of the pull request
]);

function resolveProvider(roleConfig, role, roles, legacyCoder, legacyReviewer) {
  if (roleConfig.provider) return roleConfig.provider;

  // If model has "provider/model" format (e.g. "gemini/pro"), extract the provider
  if (roleConfig.model && roleConfig.model.includes("/")) {
    const inferredProvider = roleConfig.model.split("/")[0].toLowerCase();
    if (agentFamily(inferredProvider)) return inferredProvider; // a single-family CLI's name
  }

  if (role === "coder") return legacyCoder;
  if (role === "reviewer") return legacyReviewer;
  if (CODER_INHERITED_ROLES.has(role)) return roles.coder?.provider || legacyCoder;
  return null;
}

/**
 * "gemini/pro" → "pro" when the role names no provider (the prefix is its provider).
 * A single-vendor CLI (claude, codex) and agy always lose the prefix, whatever it
 * is: "anthropic/claude-sonnet-5-5" on claude is "claude-sonnet-5-5". The whole name
 * is right only for a multi-provider host (isMultiProviderHost: opencode, aider,
 * copilot...): opencode with "google/gemini-2.5-pro" is one model of opencode.
 */
function stripOwnProviderPrefix(roleConfig) {
  const { model, provider } = roleConfig;
  if (!model.includes("/")) return model;
  const [prefix, ...rest] = model.split("/");
  if (provider && isMultiProviderHost(String(provider))
    && prefix.toLowerCase() !== String(provider).toLowerCase()) return model;
  return rest.join("/");
}

function resolveModel(roleConfig, role, config) {
  if (roleConfig.model) {
    return { model: stripOwnProviderPrefix(roleConfig), inherited: false };
  }
  if (role === "coder") return { model: config?.coder_options?.model ?? null, inherited: false };
  if (role === "reviewer") return { model: config?.reviewer_options?.model ?? null, inherited: false };
  if (CODER_INHERITED_ROLES.has(role)) {
    const model = config?.coder_options?.model ?? null;
    return { model, inherited: !!model };
  }
  return { model: null, inherited: false };
}

/** The generic path: declared role, else the legacy key or the coder it inherits. resolveTester builds on it. */
function resolveDeclaredRole(config, role) {
  const roles = config?.roles || {};
  const roleConfig = roles[role] || {};
  const legacyCoder = config?.coder || null;
  const legacyReviewer = config?.reviewer || null;

  const provider = resolveProvider(roleConfig, role, roles, legacyCoder, legacyReviewer);
  let { model } = resolveModel(roleConfig, role, config);

  // Drop model if incompatible with the resolved provider (inherited or explicit)
  if (provider && model && !isModelCompatible(provider, model)) {
    model = null;
  }

  return { provider, model };
}

/** HU-5327: one source of truth, the tester resolves through resolveTester (Solomon default, refused when it is the coder). */
export function resolveRole(config, role) {
  return role === "tester" ? resolveTester(config) : resolveDeclaredRole(config, role);
}

/** HU-5327: who writes a card's tests: roles.tester, else Solomon's agent and model; never the coder (ADR 2026-11-27).
 * @returns {{provider: string, model: string|null, source: "tester"|"solomon"}|{provider: null, refused: string}}
 */
export function resolveTester(config) {
  const declared = resolveDeclaredRole(config, "tester");
  const source = declared.provider ? "tester" : "solomon";
  const { provider, model } = declared.provider ? declared : resolveDeclaredRole(config, "solomon");
  if (!provider) return { provider: null, refused: "no agent resolves for the tester (roles.tester nor roles.solomon)" };
  // HU-5945 (ADR 0090): a single-agent panel allows the coder as tester; kj test marks the contract as the same AI.
  const singleAgent = config?.panel?.single_agent === true;
  // HU-6163: the coder's CLI is its AI unless the models both run prove two families; another CLI of its family is marked by kj test.
  if (!singleAgent && sameCli(provider, model, resolveDeclaredRole(config, "coder"))) return { provider: null, refused: `the tester (${source}: ${provider}) is the coder's agent` };
  return { provider, model, source };
}

// Pipeline roles checked when commandName is "run": [pipelineKey, roleName]
// HU-5327: no tester here; kj run is retired (5.0) and a refused tester is enforced where tests are written, kj test (HU-5329).
const RUN_PIPELINE_ROLES = [
  ["reviewer", "reviewer"], ["triage", "triage"], ["planner", "planner"],
  ["refactorer", "refactorer"], ["researcher", "researcher"],
  ["security", "security"], ["impeccable", "impeccable"]
];

// Direct command-to-role mapping for non-"run" commands
const COMMAND_ROLE_MAP = {
  discover: ["discover"],
  plan: ["planner"],
  code: ["coder"],
  review: ["reviewer"]
};

function requiredRolesFor(commandName, config) {
  if (commandName !== "run") {
    return COMMAND_ROLE_MAP[commandName] || [];
  }
  const required = ["coder"];
  for (const [pipelineKey, roleName] of RUN_PIPELINE_ROLES) {
    const pipelineEntry = config?.pipeline?.[pipelineKey];
    // reviewer defaults to enabled (only excluded if explicitly false)
    const isEnabled = pipelineKey === "reviewer"
      ? pipelineEntry?.enabled !== false
      : Boolean(pipelineEntry?.enabled);
    if (isEnabled) required.push(roleName);
  }
  return required;
}

export function validateConfig(config, commandName = "run") {
  const errors = [];
  if (!new Set(["paranoid", "strict", "standard", "relaxed", "custom"]).has(config.review_mode)) {
    errors.push(`Invalid review_mode: ${config.review_mode}`);
  }
  if (!new Set(["tdd", "standard"]).has(config.development?.methodology)) {
    errors.push(`Invalid development.methodology: ${config.development?.methodology}`);
  }

  const requiredRoles = requiredRolesFor(commandName, config);
  for (const role of requiredRoles) {
    const { provider } = resolveRole(config, role);
    if (!provider) {
      errors.push(
        `Missing provider for required role '${role}'. Set 'roles.${role}.provider' or pass '--${role} <name>'`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }

  return config;
}
