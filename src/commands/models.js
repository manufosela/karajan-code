// HU-5415 (ADR 0074): `kj models`, read-only; it never changes a model itself.
import { modelRadar } from "../models/radar.js";

const section = (title, items) => [title, ...(items.length ? items.map((i) => `  ${i}`) : ["  none"])];

export function formatRadar({ agents, proposals, retired, notes }) {
  const lines = Object.entries(agents).flatMap(([agent, models]) => section(agent, models));
  lines.push(...section("Proposals (never applied by kj)", proposals.map((p) => `${p.agent}: ${p.current} -> ${p.proposed}`)));
  lines.push(...section("Retired (no longer offered by the CLI)", retired.map((r) => `${r.agent}: ${r.model}`)));
  if (notes.length) lines.push(...section("Notes", notes));
  return `${lines.join("\n")}\n`;
}

export function modelsCommand({ flags = {}, radar = modelRadar, out = process.stdout } = {}) {
  const result = radar();
  out.write(flags.json ? `${JSON.stringify(result)}\n` : formatRadar(result));
  return result;
}
