/**
 * HU-4623 (ADR 0064 decision 4): with every account of the project out of its limit, may the rescue key
 * serve this call? The rules decide (rescueDecision); what already went through the key comes from the usage record.
 */
import { getKarajanHome } from "../utils/paths.js";
import { readUsage } from "../usage/record.js";
import { rescueDecision, rescueFor, rescueKey } from "./rescue.js";

/** The variable each CLI reads an API key from. */
const KEY_VAR = { claude: "ANTHROPIC_API_KEY", codex: "OPENAI_API_KEY" };

/** USD the provider's rescue key cost today and this month (UTC, like the usage files). */
export function spentOn(provider, now, home) {
  const iso = now.toISOString();
  const calls = readUsage(iso.slice(0, 7), { home }).filter((c) => c.rescue === true && c.provider === provider);
  const sum = (list) => list.reduce((total, c) => total + (Number.isFinite(c.costUsd) ? c.costUsd : 0), 0);
  return { month: sum(calls), day: sum(calls.filter((c) => c.ts?.startsWith(iso.slice(0, 10)))) };
}

/** @returns {{env: object}|{denied: string}} the env that runs the call on the key, or why it may not. */
export function rescuePlan(provider, { home = getKarajanHome(), now = new Date(), role, model } = {}) {
  const variable = KEY_VAR[provider];
  if (!variable) throw new Error(`rescue: no key variable for "${provider}"`);
  const { rules, hasKey } = rescueFor(provider, { home });
  // The limit is reached by definition: this is only asked once every account is out.
  const spent = hasKey ? spentOn(provider, now, home) : {};
  const decision = rescueDecision({ rules, hasKey, now, spent, role, model, limitReached: true });
  return decision.allow ? { env: { [variable]: rescueKey(provider, { home }) } } : { denied: decision.reason };
}
