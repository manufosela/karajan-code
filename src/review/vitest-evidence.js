// HU-5803: a vitest file of the diff passed only if vitest's own JSON report, written by this run, says a
// test of it ran and passed: skipped, todo and empty files exit 0 too.
// Scope limit: this catches hollow, skipped or unrun tests; it does not sandbox hostile test code, which
// runs as the same user and could forge the report.
import { closeSync, constants, existsSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const MAX_REPORT_BYTES = 8 * 1024 * 1024;

export const PASSED = "passed";
export const FAILED = "failed";
// HU-6366: the file failed before any of its tests ran, said as kj test says it and with its error: the console's last lines may have lost it.
const UNLOADED = `${FAILED} to run`;
const MAX_ERROR_CHARS = 1000;
const HOLLOW = "insufficient evidence: no test ran (all skipped or todo)";
const BAD_ENTRY = "insufficient evidence: kj cannot read its report entry";
const UNREADABLE = "insufficient evidence (unreadable report)";
const ABSENT = "not run: absent from vitest's report";
const NO_REPORT = "not run: vitest wrote no report";
// The diff-tests gate says it and the card's cycle reads it back (HU-6366): one phrase for both.
const UNPROVEN = " test file(s) of the diff without evidence of passing: ";

/** The one line that names the files with no evidence of passing, each with its state. */
export const unprovenLine = (files) => `${files.length}${UNPROVEN}${files.map(({ file, state }) => `${file}: ${state}`).join("; ")}`;

/** The files that line names, each with its state, or null for any other line, one that only quotes it included. */
export function unprovenIn(line) {
  const [count, named] = line.split(UNPROVEN);
  if (!named || !/^\d+$/.test(count)) return null;
  return named.split("; ").map((entry) => {
    const [file, ...state] = entry.split(": ");
    return { file, state: state.join(": ") };
  });
}

/** The absolute path with symlinks resolved: runners list real paths. */
export function canonical(dir, file) {
  const absolute = path.resolve(dir, file);
  return existsSync(absolute) ? realpathSync(absolute) : absolute;
}

/** The text of a regular file (never a symlink) of at most the cap, counted on what is read; else throws. */
function readCapped(file) {
  if (!lstatSync(file).isFile()) throw new Error("not a regular file");
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const buffer = Buffer.alloc(MAX_REPORT_BYTES + 1);
    let size = 0;
    let read = -1;
    while (read !== 0 && size < buffer.length) {
      read = readSync(fd, buffer, size, buffer.length - size, null);
      size += read;
    }
    if (size > MAX_REPORT_BYTES) throw new Error("report over the size cap");
    return buffer.toString("utf8", 0, size);
  } finally {
    closeSync(fd);
  }
}

/** The report's entries, or the state every file gets when there are none to read. */
function readReport(file) {
  try {
    const entries = JSON.parse(readCapped(file))?.testResults;
    return Array.isArray(entries) && entries.every((entry) => typeof entry?.name === "string") ? { entries } : { state: UNREADABLE };
  } catch (error) {
    return { state: error.code === "ENOENT" ? NO_REPORT : UNREADABLE };
  }
}

function entryState({ status, message, assertionResults }) {
  const assertions = Array.isArray(assertionResults) ? assertionResults : null;
  if (status === FAILED && assertions?.length === 0) return `${UNLOADED}: ${String(message ?? "").replaceAll(/\s+/g, " ").slice(0, MAX_ERROR_CHARS)}`;
  if (status === FAILED || assertions?.some((a) => a?.status === FAILED)) return FAILED;
  if (typeof status !== "string" || !assertions?.every((a) => typeof a?.status === "string")) return BAD_ENTRY;
  return assertions.some((a) => a.status === PASSED) ? PASSED : HOLLOW;
}

/** One file may have several entries (vitest projects): the worst wins, else one passing assertion is enough. */
function fileState(states = []) {
  if (states.length === 0) return ABSENT;
  return states.find((state) => state.startsWith(UNLOADED)) ?? [FAILED, BAD_ENTRY, PASSED].find((state) => states.includes(state)) ?? HOLLOW;
}

/** The state of each file, in order, and whether the report could be read. */
function judge(reportFile, dir, files) {
  const { entries, state } = readReport(reportFile);
  if (!entries) return { states: files.map(() => state), hasReport: false };
  const byPath = new Map();
  for (const entry of entries) {
    const key = canonical(dir, entry.name);
    byPath.set(key, [...(byPath.get(key) ?? []), entryState(entry)]);
  }
  return { states: files.map((file) => fileState(byPath.get(canonical(dir, file)))), hasReport: true };
}

/** Runs vitest with its JSON report in a fresh temporary dir of this run, and judges each file from it. */
export async function runWithEvidence(run, { command, args }, { dir, files }) {
  const reportDir = mkdtempSync(path.join(tmpdir(), "kj-vitest-report-"));
  const reportFile = path.join(reportDir, "report.json");
  const reporting = ["--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`];
  try {
    const result = await run(command, [...args, ...reporting, ...files], { cwd: dir });
    return { result, evidence: judge(reportFile, dir, files) };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}
