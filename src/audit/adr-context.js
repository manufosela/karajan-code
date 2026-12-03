// Accepted ADRs for `kj audit` (HU-5299, slice 3 of HU-5282): the architecture dimension
// checks the code against them. Best effort, never throws.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { listAdrs } from "../environment/adr.js";

const MAX_ADRS = 40, MAX_DECISION_CHARS = 600;

/** The text of the "## Decision" section, up to the next heading, trimmed. */
function decisionOf(text) {
  const match = /^## Decision[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
  return (match?.[1] ?? "").trim().slice(0, MAX_DECISION_CHARS);
}

export async function collectAcceptedAdrs(projectDir) {
  try {
    const accepted = (await listAdrs(projectDir)).filter((a) => a.status.trim().toLowerCase() === "accepted");
    const newest = accepted.toSorted((a, b) => b.number - a.number).slice(0, MAX_ADRS);
    const adrs = await Promise.all(newest.map(async ({ number, title, file }) => ({
      number, title, decision: decisionOf(await readFile(path.join(projectDir, file), "utf8")),
    })));
    return { available: true, adrs };
  } catch (err) {
    return { available: false, reason: `ADRs could not be read: ${err.message}` };
  }
}
