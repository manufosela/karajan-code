/**
 * HU-5655 (ADR 0080): each language spends the PR line budget at its own rate,
 * chosen by file extension. The configured limit stays the base (JS/TS): a
 * file's net lines count divided by its language factor, so a Swift-only PR
 * may add twice the lines of a JS-only one and a mixed PR shares one budget.
 */

// One table, one place: changing a factor changes every repo's budget.
const FACTORS = [
  [2, ["swift", "m", "mm"]],
  [1.5, ["kt", "kts", "java", "cs", "dart", "scala", "c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx"]],
  [1.25, ["go", "rs", "php", "css", "scss", "html", "htm", "vue", "svelte", "astro"]],
];
const FACTOR_OF = new Map(FACTORS.flatMap(([factor, exts]) => exts.map((ext) => [ext, factor])));

// Budget lines are counted in sixtieths, so every factor weighs a whole number
// of units and the comparison with the limit is exact (no float drift).
export const BUDGET_UNITS = 60;

/** @param {string} file @returns {number} the language factor of a path, 1 when unknown */
export function languageFactor(file) {
  const ext = /\.([^./]+)$/.exec(String(file || ""))?.[1]?.toLowerCase();
  return FACTOR_OF.get(ext) ?? 1;
}

/** @param {string} file @returns {number} budget units one net line of this file weighs */
export const unitsPerLine = (file) => BUDGET_UNITS / languageFactor(file);

/** @param {number} n budget lines @returns {string} at most two decimals */
export const formatBudget = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""));

/** The note naming the budget lines, only when they differ from the raw net lines. */
export const budgetNote = (raw, budget) => (raw === budget ? "" : ` (${formatBudget(budget)} budget lines by language)`);

/**
 * The policy kernel names only the metric it judged (the budget lines): the
 * net_lines_added violations also name the raw net lines when they differ.
 *
 * @param {object[]} violations
 * @param {object} policy
 * @param {{raw: number, budget: number}} lines
 * @returns {object[]}
 */
export function annotateBudgetViolations(violations, policy, { raw, budget }) {
  if (raw === budget) return violations;
  const ids = new Set((policy?.invariants || [])
    .filter((i) => i.kind === "diff-threshold" && i.metric === "net_lines_added").map((i) => i.id));
  const note = ` (${raw} raw net lines of code weigh ${formatBudget(budget)} budget lines by language)`;
  return violations.map((v) => (ids.has(v.rule_id) ? { ...v, reason: `${v.reason}${note}` } : v));
}
