// Accepted ADRs for `kj audit` (HU-5299, slice 3 of HU-5282): the architecture dimension
// checks the code against them. Best effort, never throws.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { listAdrs } from "../environment/adr.js";

const MAX_ADRS = 40, MAX_DECISION_CHARS = 600;

// A level-2 heading whose first word is Decision or Decisión (any case, anything after it),
// its section running to the next level-2 heading or the end of the file.
const DECISION_SECTION = /^## +decisi[oó]n(?![\p{L}\p{N}_])[^\n]*(?:\n|$)([\s\S]*?)(?=^## |(?![\s\S]))/imu;

/** The text of the Decision section, trimmed; empty when the ADR has none. */
function decisionOf(text) {
  const match = DECISION_SECTION.exec(text);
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
