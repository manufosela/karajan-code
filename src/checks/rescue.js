/**
 * HU-5673 (ADR 0064 decision 4): kj doctor shows, per provider with a rescue key, that it is on, its rules
 * (limit, window, roles, models), its daily and monthly budget and what the key spent today and this month
 * (UTC, like the usage record). It reads the rules and whether a key exists, never the key.
 */
import { ACCOUNT_VAR } from "../utils/agent-home.js";
import { getKarajanHome } from "../utils/paths.js";
import { rescueFor } from "../accounts/rescue.js";
import { spentOn } from "../accounts/rescue-plan.js";
import { describeRules } from "../commands/account-rescue.js";
import { STRATEGY } from "./types.js";

const usd = (amount) => `$${amount.toFixed(2)}`;
const budget = (amount) => (amount === undefined ? "uncapped" : usd(amount));

/** @returns {string} one provider's line: on, its rules, each budget beside what it spent */
function providerLine(provider, { dailyBudget, monthlyBudget, ...rules }, spent) {
  return `  ${provider}: on (key set); ${describeRules(rules)}; `
    + `daily budget ${budget(dailyBudget)}, spent today ${usd(spent.day)}; `
    + `monthly budget ${budget(monthlyBudget)}, spent this month ${usd(spent.month)}`;
}

/** @returns {import("./types.js").CheckResult} */
function detectRescue(home, now) {
  try {
    const lines = Object.keys(ACCOUNT_VAR)
      .map((provider) => ({ provider, ...rescueFor(provider, { home }) }))
      .filter((entry) => entry.hasKey)
      .map(({ provider, rules }) => providerLine(provider, rules, spentOn(provider, now, home)));
    if (lines.length === 0) return { ok: true, severity: "info", detail: "no rescue key set" };
    return { ok: true, severity: "info", detail: [`${lines.length} provider(s) with a rescue key`, ...lines].join("\n") };
  } catch (error) {
    // rescue.js and the usage record keep the key and the file's content out of their messages.
    return { ok: false, severity: "warn", detail: error.message, fix: "Fix or remove the named file, then run kj doctor again" };
  }
}

/** @returns {import("./types.js").Check[]} */
export function getRescueChecks() {
  return [{ name: "rescue-keys", label: "Rescue API keys", strategy: STRATEGY.NONE,
    detect: async () => detectRescue(getKarajanHome(), new Date()) }];
}
