// HU-5415 (ADR 0074): `kj models`; it never changes a model itself, only `kj models accept` on the user's word (HU-5437).
import { loadConfig } from "../config.js";
import { probeClaudeModels } from "../models/claude-probe.js";
import { effectiveRoleTables, modelRadar } from "../models/radar.js";
import { readAllUsage, weighProposals } from "../models/usage-figures.js";
import { retiredPins } from "../models/config-pins.js";
import { acceptProposal, dismissProposal, withoutDismissed } from "../models/model-choices.js";
import { replaceRetiredAction } from "./retired-models.js";

const section = (title, items) => [title, ...(items.length ? items.map((i) => `  ${i}`) : ["  none"])];
const unknown = (value, show) => (value == null ? "?" : show(value));

/** "2 calls, 800 tokens, 5.0 s", or "no record" (HU-5436). */
function formatFigures({ calls, meanTokens, meanDurationMs }) {
  if (!calls) return "no record";
  return `${calls} call${calls === 1 ? "" : "s"}, ${unknown(meanTokens, String)} tokens, ${unknown(meanDurationMs, (ms) => (ms / 1000).toFixed(1))} s`;
}

// HU-5441: a reviewer model also shows how often it rejected.
function formatModelFigures(p, model, figures) {
  if (p.role !== "reviewer") return `${model}: ${formatFigures(figures)}`;
  const rate = figures.rejectionRate == null ? "no verdict record" : `${Math.round(figures.rejectionRate * 100)}% rejected`;
  return `${model}: ${formatFigures(figures)}, ${rate}`;
}

function formatProposal(p) {
  const head = `${p.agent} ${p.role}: ${p.current} -> ${p.proposed}`;
  const figures = `${formatModelFigures(p, p.current, p.usage.current)}; ${formatModelFigures(p, p.proposed, p.usage.proposed)}`;
  return [`${head} (${figures})`, p.trial].filter(Boolean).join("; ");
}

// HU-5442: a pin names its role and the config file it came from.
const formatRetired = (r) => (r.file ? `${r.agent}: ${r.model} (${r.role}, pinned in ${r.file})` : `${r.agent}: ${r.model}`);

/** Text of a radar result already weighed by weighProposals (each proposal carries usage). */
export function formatRadar({ agents, proposals, retired, notes }) {
  const lines = [
    ...Object.entries(agents).flatMap(([agent, models]) => section(agent, models)),
    ...section("Proposals (never applied by kj)", proposals.map(formatProposal)),
    ...section("Retired (no longer offered by the CLI)", retired.map(formatRetired)),
    ...(notes.length ? section("Notes", notes) : []),
  ];
  return `${lines.join("\n")}\n`;
}

export function modelsCommand({ flags = {}, radar = modelRadar, readCalls = readAllUsage, out = process.stdout } = {}) {
  const result = weighProposals(radar(), { readCalls });
  out.write(flags.json ? `${JSON.stringify(result)}\n` : formatRadar(result));
  return result;
}

/** HU-5442: the radar plus the config pins whose agent's list was read (no note) and no longer offers them. */
export async function radarWithPins({ radar = modelRadar, pins = retiredPins } = {}) {
  const result = radar();
  const read = Object.entries(result.agents).filter(([agent]) => !result.notes.some((n) => n.startsWith(`${agent}:`)));
  try { result.retired.push(...(await pins(Object.fromEntries(read)))); } catch (error) {
    result.notes.push(`config: could not read its pinned models (${error.message.split("\n")[0]})`);
  }
  return result;
}

export async function modelsAction({ flags = {}, action, choice } = {}) {
  if (action === "probe") return probeClaudeModels().catch(() => {}); // HU-6333: the background run, silent
  if (action === "replace-retired") return replaceRetiredAction();
  if (action) return choiceAction(action, choice);
  const { config } = await loadConfig(process.cwd());
  const result = withoutDismissed(await radarWithPins({ radar: () => modelRadar({ tables: effectiveRoleTables(config) }) }));
  return modelsCommand({ flags, radar: () => result });
}

// HU-5437: `kj models accept|dismiss <agent> <role> <model>`; a refused choice exits non-zero, writing nothing.
async function choiceAction(action, choice) {
  try {
    if (!["accept", "dismiss"].includes(action)) throw new Error(`unknown action "${action}": use accept or dismiss`);
    process.stdout.write(`${action === "accept" ? await acceptProposal(choice) : dismissProposal(choice)}\n`);
  } catch (error) { process.stderr.write(`kj models: ${error.message}\n`); process.exitCode = 1; }
}
