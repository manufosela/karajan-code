// HU-5415 (ADR 0074): `kj models`, read-only; it never changes a model itself.
import { modelRadar } from "../models/radar.js";
import { readAllUsage, weighProposals } from "../models/usage-figures.js";

const section = (title, items) => [title, ...(items.length ? items.map((i) => `  ${i}`) : ["  none"])];
const unknown = (value, show) => (value == null ? "?" : show(value));

/** "2 calls, 800 tokens, 5.0 s", or "no record" (HU-5436). */
function formatFigures({ calls, meanTokens, meanDurationMs }) {
  if (!calls) return "no record";
  return `${calls} call${calls === 1 ? "" : "s"}, ${unknown(meanTokens, String)} tokens, ${unknown(meanDurationMs, (ms) => (ms / 1000).toFixed(1))} s`;
}

function formatProposal(p) {
  const head = `${p.agent} ${p.role}: ${p.current} -> ${p.proposed}`;
  const figures = `${p.current}: ${formatFigures(p.usage.current)}; ${p.proposed}: ${formatFigures(p.usage.proposed)}`;
  return [`${head} (${figures})`, p.trial].filter(Boolean).join("; ");
}

/** Text of a radar result already weighed by weighProposals (each proposal carries usage). */
export function formatRadar({ agents, proposals, retired, notes }) {
  const lines = Object.entries(agents).flatMap(([agent, models]) => section(agent, models));
  lines.push(...section("Proposals (never applied by kj)", proposals.map(formatProposal)));
  lines.push(...section("Retired (no longer offered by the CLI)", retired.map((r) => `${r.agent}: ${r.model}`)));
  if (notes.length) lines.push(...section("Notes", notes));
  return `${lines.join("\n")}\n`;
}

export function modelsCommand({ flags = {}, radar = modelRadar, readCalls = readAllUsage, out = process.stdout } = {}) {
  const result = weighProposals(radar(), { readCalls });
  out.write(flags.json ? `${JSON.stringify(result)}\n` : formatRadar(result));
  return result;
}
