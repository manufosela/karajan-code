/**
 * Which family a model or an agent CLI belongs to, and whether a model fits a CLI. A leaf module (HU-6163): the
 * dead-model store reads it without importing role resolution, so resolveTester can judge the tester by the model
 * family it runs. role-resolver.js re-exports every function here.
 */

/**
 * Check if a model string is compatible with an agent provider.
 * Only returns false when the model clearly belongs to a DIFFERENT family.
 * Returns true if we can't determine or if the model is ambiguous.
 *
 * KJC-BUG-0144: exported and family-based, the same check guards
 * BaseAgent.getRoleModel so per-role defaults (e.g. start's haiku) never
 * reach a provider from another family.
 */
const AGENT_MODEL_SIGNATURES = {
  claude: ["claude", "sonnet", "opus", "haiku"],
  codex: ["o4-", "o3-", "gpt-", "codex"],
  gemini: ["gemini", "flash-"]
};

// Single-family CLIs: they only serve their own vendor's models. Agents NOT
// in this map (agy, aider, opencode, copilot, kimi...) are multi-model hosts —
// they route to arbitrary models, so any model name is allowed there.
const AGENT_FAMILY = { claude: "claude", codex: "codex", gemini: "gemini" };

// HU-6104: agy serves Gemini and Claude models; with none declared it runs its own default, a Gemini one.
const DEFAULT_MODEL_FAMILY = { agy: "gemini" };
// Aliases of the claude CLI (e.g. roles.start's default), no model id of agy.
const BARE_CLAUDE_ALIAS = /^(haiku|sonnet|opus)$/i;
// HU-6104: a vendor prefix names its family when the model's own name says none ("openai/o5" on opencode).
const VENDOR_FAMILY = { anthropic: "claude", openai: "codex", google: "gemini" };

export function modelFamily(model) {
  const lower = model.toLowerCase();
  for (const [family, signatures] of Object.entries(AGENT_MODEL_SIGNATURES)) {
    if (signatures.some(s => lower.includes(s))) return family;
  }
  return lower.includes("/") ? VENDOR_FAMILY[lower.split("/")[0]] ?? null : null;
}

/** KJC-TSK-1195: the vendor family of a single-family CLI; null for multi-model hosts. */
export const agentFamily = (agent) => AGENT_FAMILY[agent] ?? null;

/** HU-6104: a host its users point at their own providers; agy is multi-model only within its own account. */
export const isMultiProviderHost = (agent) => !agentFamily(agent) && !DEFAULT_MODEL_FAMILY[agent];

/**
 * HU-6104: the family of the model that runs: the single-family CLI's, else the declared model's, else (none declared)
 * the host's default. Null when nobody knows it (a declared model of an unknown name, even on agy, or opencode or
 * copilot with no model): unknown, never another AI.
 */
export const effectiveFamily = (agent, model = null) =>
  agentFamily(agent) ?? (model ? modelFamily(model) : DEFAULT_MODEL_FAMILY[agent] ?? null);

export function isModelCompatible(agent, model) {
  if (!model || !agent) return true;
  if (agent === "agy" && BARE_CLAUDE_ALIAS.test(model)) return false;
  const agentFamily = AGENT_FAMILY[agent];
  if (!agentFamily) return true; // multi-model host — bring your own model
  const family = modelFamily(model);
  if (!family) return true; // ambiguous/custom/local — allow it
  return family === agentFamily;
}
