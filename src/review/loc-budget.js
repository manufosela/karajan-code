/**
 * What counts toward the PR size budget (KJC-BUG-0205).
 *
 * The budget exists to cap CODE growth. Two implementations of that rule had
 * drifted apart: CI excluded lockfiles, build output and the docs tree, while
 * the local gate summed every line of the diff. A doc-only PR was warned at 234
 * lines locally and counted 104 in CI, and a gate that cries wolf in one place
 * and not the other teaches people to believe neither.
 *
 * Two rules decide what is exempt, and they are not the same rule:
 *  - GENERATED output never counts: nobody wrote it, and the reviewer reads the
 *    source that produced it.
 *  - HUMAN documentation never counts either. Rationing docs is how a project
 *    ends up shipping features nobody can discover (which is exactly what
 *    happened in 4.33.0, see KJC-TSK-0871).
 *
 * And one thing that DOES count, on purpose: AI-rule files (CLAUDE.md,
 * AGENTS.md, templates/**). They enter the agent's context on every run, so
 * unbounded growth there dilutes the signal the agent receives.
 */

import { BUDGET_UNITS, unitsPerLine } from "./language-budget.js";
import { isConventionalTest, testDirsAbove } from "../test/test-paths.js";

// Generated or vendored: nobody typed it. KJC-BUG-0347: also what the review and
// Solomon prompts summarize instead of pasting whole.
const GENERATED = [
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)coverage\//,
  /(^|\/)node_modules\//,
  /(^|\/)\.astro\//,
  /(^|\/)public\/docs\//,
  /\.min\.(js|css)$/,
  /\.map$/,
  /\.snap(shot)?$/,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|npm-shrinkwrap\.json)$/,
  /\.lock$/,
  /(^|\/)tests\/_diet\//,
  // KJC-BUG-0318: the plan `kj plan share` writes, at the project root only.
  /^\.karajan-shared\/plans\/[^/]+\.json$/,
];

const EXEMPT = [
  ...GENERATED,
  // Human documentation, wherever the project keeps it. The landing's docs
  // moved into the monorepo (MONO-3) and the old root-anchored `docs/` rule
  // stopped matching them, which is how documenting started costing budget.
  /(^|\/)docs\/.*\.(md|mdx|txt|rst)$/,
  /^(CHANGELOG|README|CODE_OF_CONDUCT|CONTRIBUTING|SECURITY)(\.[a-z-]+)?\.md$/,
  /^(MIGRATION|TODO).*\.md$/,
];

// The exceptions to the exception: these ARE the agent's context.
export const AI_RULES = [/^CLAUDE\.md$/, /^AGENTS\.md$/, /^GEMINI\.md$/, /(^|\/)templates\//];

/** Whether nobody typed this file (lockfile, build output, snapshot...). */
export function isGenerated(file) {
  return Boolean(file) && GENERATED.some((re) => re.test(file));
}

/**
 * @param {string} file
 * @param {Set<string>} [generated] files the repo marks linguist-generated (KJC-BUG-0544)
 * @returns {boolean}
 */
export function countsTowardBudget(file, generated) {
  if (!file) return false;
  // AI-rule files always count: marking them generated does not take them out of the budget.
  if (AI_RULES.some((re) => re.test(file))) return true;
  if (generated?.has(file)) return false;
  return !EXEMPT.some((re) => re.test(file));
}

// HU-5525, HU-6267: what the budget counts as a test, by the shared classifier. A test directory anywhere counts,
// except a src/test/ (kj's own holds production code): there only a test name or a JVM source set makes a test.
export function isTestFile(file) {
  return isConventionalTest(file) || testDirsAbove(file).some((dir) => !/(^|\/)src\/test$/.test(dir));
}

const toRow = (a, r, from, to) => ({ added: Number(a), removed: Number(r), from, to });

/**
 * KJC-BUG-0504: parse `git diff -M --numstat -z`. A plain entry is
 * added TAB removed TAB path NUL; a rename is added TAB removed TAB NUL old NUL new NUL,
 * so a file literally named "a => b" can never be taken for a move. Output
 * without NUL (plain --numstat lines) has no renames and is read line by line.
 *
 * @param {string} raw
 * @returns {{added: number, removed: number, from: string, to: string}[]} binary counts are NaN
 */
export function parseNumstat(raw) {
  const text = String(raw || "");
  if (!text.includes("\0")) {
    return text.split("\n").filter((l) => l.trim()).map((l) => {
      const [a, r, ...path] = l.split("\t");
      return toRow(a, r, path.join("\t"), path.join("\t"));
    });
  }
  const parts = text.split("\0");
  const rows = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const [a, r, ...rest] = parts[i].split("\t");
    const path = rest.join("\t");
    if (path === "") { rows.push(toRow(a, r, parts[i + 1], parts[i + 2])); i += 2; } else rows.push(toRow(a, r, path, path));
  }
  return rows;
}

/** Lines of a text as git counts them: an empty file has none. */
export function countLines(text) {
  return text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/** `git show` spec of a path at the revision the diff was taken against: the index when staged, else the range's head. */
export const showSpec = (range, path) => `${range ? (range.split(/\.{2,3}/)[1] || "HEAD") : ""}:${path}`;

const rowsOf = (numstat) => (Array.isArray(numstat) ? numstat : parseNumstat(numstat)).filter((r) => Number.isFinite(r.added) && Number.isFinite(r.removed));
const entersBudget = (row, generated) => row.from !== row.to && !countsTowardBudget(row.from, generated) && countsTowardBudget(row.to, generated);
// HU-5525: a counted file moved between tests and code changes the budget it is counted in.
const changesSide = (row, generated) => isTestFile(row.from) !== isTestFile(row.to)
  && countsTowardBudget(row.from, generated) && countsTowardBudget(row.to, generated);
// HU-5655: and one moved between languages that weigh differently changes the rate it is counted at.
const changesLanguage = (row, generated) => unitsPerLine(row.from) !== unitsPerLine(row.to)
  && countsTowardBudget(row.from, generated) && countsTowardBudget(row.to, generated);

/**
 * A pure rename shows 0/0, so a move OUT of an exempt path into a counted one
 * would bring its whole file in for free: its destination is counted whole.
 * HU-5525: so is a move between tests and code, whose whole size changes budget.
 * HU-5655: and a move between languages, whose whole size changes weight.
 *
 * @param {string} numstat `git diff -M --numstat -z` output
 * @param {(path: string) => Promise<string>} read the content of a destination path at the diffed revision
 * @returns {Promise<(path: string) => number|undefined>} the `linesOf` the budget functions take
 */
export async function movedLines(numstat, read, generated) {
  const lines = new Map();
  const moved = rowsOf(numstat).filter((r) => entersBudget(r, generated) || changesSide(r, generated) || changesLanguage(r, generated));
  for (const row of moved) lines.set(row.to, countLines(await read(row.to)));
  return (path) => lines.get(path);
}

function linesAfterMove(row, linesOf) {
  const lines = linesOf?.(row.to);
  if (lines === undefined) throw new Error(`loc-budget: ${row.from} moved into ${row.to} needs its line count (linesOf)`);
  return lines;
}

function weigh(row, linesOf, generated) {
  if (!countsTowardBudget(row.to, generated)) return { added: 0, net: 0, exempt: row.added };
  if (!entersBudget(row, generated)) return { added: row.added, net: row.added - row.removed, exempt: 0 };
  const lines = linesAfterMove(row, linesOf);
  return { added: lines, net: lines, exempt: 0 };
}

/**
 * HU-5525: the part of a row's net that falls on the test budget; the rest is
 * code's. A file moved between tests and code takes its whole size to its new
 * side and its whole former size out of the old one: crediting only the
 * rename's net would let a 300-line test enter the code budget as one line.
 */
function testShare(row, w, linesOf, generated) {
  if (!changesSide(row, generated)) return isTestFile(row.to) ? w.net : 0;
  const after = linesAfterMove(row, linesOf);
  return isTestFile(row.to) ? after : -(after - row.added + row.removed);
}

/**
 * KJC-BUG-0208 — the policy invariant `net_lines_added` summed the whole
 * numstat, so the same diff printed 174 in the size gate and 202 in the policy,
 * two lines apart. One rule, one number: the metric is netted over the files
 * that count, and what does not count is still said out loud.
 *
 * @param {string} numstat output of `git diff -M --numstat -z`
 * @param {(path: string) => number|undefined} [linesOf] see movedLines
 * @returns {{net: number, codeNet: number, testNet: number, exempt: number}}
 */
export function budgetedNet(numstat, linesOf, generated) {
  let net = 0;
  let testNet = 0;
  let exempt = 0;
  for (const row of rowsOf(numstat)) {
    const w = weigh(row, linesOf, generated);
    net += w.net;
    exempt += w.exempt;
    // HU-5525: tests are counted apart from code.
    testNet += testShare(row, w, linesOf, generated);
  }
  return { net, codeNet: net - testNet, testNet, exempt };
}

/**
 * HU-5655: a row's budget units, code and tests apart. A move between languages
 * weighs as deleting its source plus adding its destination, each at its own
 * language's rate: weighing the source's lines at the destination's would let
 * detecting the rename decide whether an oversized PR passes.
 */
function rowUnits(row, linesOf, generated) {
  const units = { code: 0, test: 0 };
  if (changesLanguage(row, generated)) {
    const after = linesAfterMove(row, linesOf);
    units[isTestFile(row.to) ? "test" : "code"] += after * unitsPerLine(row.to);
    units[isTestFile(row.from) ? "test" : "code"] -= (after - row.added + row.removed) * unitsPerLine(row.from);
    return units;
  }
  const w = weigh(row, linesOf, generated);
  units.test = testShare(row, w, linesOf, generated) * unitsPerLine(row.to);
  units.code = w.net * unitsPerLine(row.to) - units.test;
  return units;
}

/**
 * HU-5655: budgetedNet plus codeBudget and testBudget, the same lines weighed
 * by language (language-budget.js): the numbers the limits judge.
 *
 * @returns {{net: number, codeNet: number, testNet: number, codeBudget: number, testBudget: number, exempt: number}}
 */
export function weighedNet(numstat, linesOf, generated) {
  let codeUnits = 0;
  let testUnits = 0;
  for (const row of rowsOf(numstat)) {
    const units = rowUnits(row, linesOf, generated);
    codeUnits += units.code;
    testUnits += units.test;
  }
  return { ...budgetedNet(numstat, linesOf, generated), codeBudget: codeUnits / BUDGET_UNITS, testBudget: testUnits / BUDGET_UNITS };
}

/**
 * HU-6257: every file with its net lines and its budget lines by language, code and tests apart
 * (exempt files at 0): the one reading both the biggest files and the split proposal take.
 * A rename keeps its old path in `from`: taking it out of the index needs both paths.
 * @returns {{file: string, from: string, net: number, code: number, tests: number}[]}
 */
export function fileBudgets(numstat, linesOf, generated) {
  return rowsOf(numstat).map((row) => {
    const units = rowUnits(row, linesOf, generated);
    return { file: row.to, from: row.from, net: weigh(row, linesOf, generated).net, code: units.code / BUDGET_UNITS, tests: units.test / BUDGET_UNITS };
  });
}

/** HU-6256: the files with the most net lines on the budget, biggest first. @returns {{file: string, net: number}[]} */
export function biggestFiles(numstat, linesOf, generated, count = 3) {
  const files = fileBudgets(numstat, linesOf, generated).map(({ file, net }) => ({ file, net }));
  return files.filter((f) => f.net > 0).toSorted((a, b) => b.net - a.net).slice(0, count);
}

/**
 * @param {string} numstat output of `git diff -M --numstat -z`
 * @param {(path: string) => number|undefined} [linesOf] see movedLines
 * @returns {{added: number, exempt: number, testAdded: number}}
 */
export function budgetedAdded(numstat, linesOf, generated) {
  let added = 0;
  let exempt = 0;
  let testAdded = 0;
  for (const row of rowsOf(numstat)) {
    const w = weigh(row, linesOf, generated);
    added += w.added;
    exempt += w.exempt;
    if (isTestFile(row.to)) testAdded += w.added;
  }
  return { added, exempt, testAdded };
}
