/** HU-5262: one JSON line per human-act decision in <KARAJAN_HOME>/acts.jsonl (0600, last 500). Never the code nor the typed text. */
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { getKarajanHome } from "../utils/paths.js";
import { scanText } from "../privacy/scan.js";

export const ACTS_LOG_MAX_LINES = 500;
const NO_LIST = { personal: [], allow: [] };
const KJ_VERSION = (() => { try { return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version; } catch { return "unknown"; } })();

export const actsLogPath = (home = getKarajanHome()) => join(home, "acts.jsonl");

/** What the typed confirmation was like, never what it said. */
export const describeTyped = (typed, nonce) => {
  const text = typeof typed === "string" ? typed : "";
  return { length: text.length, nonPrintable: /[^\x20-\x7e]/.test(text), extra: text.length > nonce.length };
};

export const typedReason = ({ length, nonPrintable, extra }) =>
  `typed text differs (length ${length}${extra ? ", longer than the code" : ""}${nonPrintable ? ", held non-printable characters" : ""})`;

/** One line, no quoted 6-hex code, nothing secret-shaped (a message that holds one is cut whole). */
export function oneLine(message) {
  const text = String(message ?? "").split("\n")[0].slice(0, 300).replace(/"[0-9a-f]{6}"/gi, '"(code cut)"');
  return scanText(text, { list: NO_LIST }).some((f) => f.severity === "block") ? "(message cut: it held something secret-shaped)" : text;
}

function trim(file) {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  if (lines.length > ACTS_LOG_MAX_LINES) writeFileSync(file, `${lines.slice(-ACTS_LOG_MAX_LINES).join("\n")}\n`, { mode: 0o600 });
}

/**
 * Appends one line. Never throws.
 * @param {{act: string, step: string, outcome: "ok"|"refused"|"failed", reason?: string|null, projectDir?: string|null, home?: string}} entry
 */
export function logAct({ act, step, outcome, reason = null, projectDir = null, home }) {
  try {
    const file = actsLogPath(home);
    const record = { at: new Date().toISOString(), act, kjVersion: KJ_VERSION, projectDir: projectDir ?? process.cwd(), step, outcome, reason: reason === null ? null : oneLine(reason) };
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
    trim(file);
  } catch { /* a witness: it never changes what the act does */ }
}

export const logActsEnd = (acts, code) => acts.forEach((act) => logAct(code ? { act, step: "exit", outcome: "failed", reason: `exit code ${code}` } : { act, step: "done", outcome: "ok" }));

/** The last `count` records, oldest first; a torn line is skipped. */
export function readActs({ home, count = 20 } = {}) {
  const file = actsLogPath(home);
  if (!existsSync(file)) return [];
  const parse = (line) => { try { return [JSON.parse(line)]; } catch { return []; } };
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap(parse).slice(-count);
}

export const formatAct = (r) => `${r.at}  ${String(r.outcome).padEnd(7)}  ${r.act}  ${r.step}${r.reason ? `  ${r.reason}` : ""}  (${r.projectDir}, kj ${r.kjVersion})`;
