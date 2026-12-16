/**
 * KJC-TSK-0910 — `kj pr-size`: the branch's size while it is being written,
 * with the SAME budget the CI gate applies (loc-budget.js). It counts what is
 * committed, what is not yet, and new files not yet added, against the merge
 * base with the base branch, so the Sentinel can warn before the gate blocks.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { baseBranchFrom } from "../config/base-branch.js";
import { commitSizeLimit } from "../review/commit-budget.js";
import { budgetNote } from "../review/language-budget.js";
import { linguistGenerated } from "../review/linguist-generated.js";
import { budgetedAdded, weighedNet, countLines, movedLines, parseNumstat } from "../review/loc-budget.js";
import { prSizeLimit } from "../review/pr-requirements.js";

const git = (projectDir, args) =>
  execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function mergeBase(projectDir, base) {
  for (const ref of [`origin/${base}`, base]) {
    try { return git(projectDir, ["merge-base", "HEAD", ref]).trim(); } catch { /* try the next ref */ }
  }
  throw new Error(`pr-size: no merge base with ${base} (nor origin/${base})`);
}

/**
 * @param {{projectDir?: string, base?: string, exclude?: string[]}} opts
 *   `exclude` (KJC-BUG-0299): paths that will not be part of the commit (what
 *   was pending before a pipeline run) are not the branch's size either.
 * @returns {Promise<{added: number, exempt: number, testAdded: number, net: number, codeNet: number, testNet: number, base: string}>}
 */
export async function branchSize({ projectDir = process.cwd(), base = "main", exclude = [] } = {}) {
  const from = mergeBase(projectDir, base);
  const skip = new Set(exclude);
  // Working tree against the merge base: committed and uncommitted together.
  const rows = parseNumstat(git(projectDir, ["diff", "-M", "--numstat", "-z", from])).filter((r) => !skip.has(r.to));
  // New files not yet added are where a branch grows while it is written.
  for (const file of git(projectDir, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter((f) => f && !skip.has(f))) {
    let text;
    try { text = readFileSync(join(projectDir, file), "utf8"); } catch { continue; }
    if (text.includes("\0")) continue; // binary
    rows.push({ added: countLines(text), removed: 0, from: file, to: file });
  }
  // The diff is against the working tree, so a file moved out of an exempt path is counted from disk.
  // KJC-BUG-0544: the work tree's attributes decide what the repo marks linguist-generated.
  const generated = linguistGenerated(rows.map((r) => r.to), { cwd: projectDir });
  const linesOf = await movedLines(rows, (path) => readFileSync(join(projectDir, path), "utf8"), generated);
  // KJC-BUG-0434: `net` is what the CI gate and the policy measure; `added` stays for its readers.
  const { net, codeNet, testNet, codeBudget, testBudget } = weighedNet(rows, linesOf, generated);
  return { ...budgetedAdded(rows, linesOf, generated), net, codeNet, testNet, codeBudget, testBudget, base };
}

// KJC-TSK-1491 (KJC-BUG-0519): the CI gate passes the PR's base and the budget, so it counts as kj does.
function limitOf(raw, flag) {
  if (raw === undefined) return null;
  if (!/^\d+$/.test(String(raw))) throw new Error(`pr-size: ${flag} must be a whole number of lines (got ${raw})`);
  return Number(raw);
}

// HU-5750 (ADR 0083): with no flag the PR ceiling judges, and blocks only with method_gates.pr_size: block.
function ceilingLimits(config) {
  return { ...prSizeLimit({ config }), mode: "ceiling", block: config?.method_gates?.pr_size === "block" };
}

// HU-5525 + HU-5750: a flag is the CI gate's per-PR budget, as before the ceiling: the limit not given is
// the commit budget's (commit-budget.js), so a CI passing --limit alone keeps its 400 test budget; over fails.
function limitsOf(flags, { projectDir, config }) {
  const limit = limitOf(flags.limit, "--limit");
  const testLimit = limitOf(flags.testLimit, "--test-limit");
  if (limit === null && testLimit === null) return ceilingLimits(config);
  const budget = commitSizeLimit({ projectDir, config });
  return {
    limit: limit ?? budget.limit,
    testLimit: testLimit ?? budget.testLimit,
    source: limit === null ? budget.source : "--limit",
    testSource: testLimit === null ? "method_gates" : "--test-limit",
    mode: "budget",
    block: true,
  };
}

// HU-5525: code and tests are judged apart, each against its own limit.
// HU-5655: what the limits judge are the lines weighed by language.
function judge(size, limits) {
  const overCode = size.codeBudget > limits.limit;
  const overTests = size.testBudget > limits.testLimit;
  return { ...size, ...limits, overCode, overTests, over: overCode || overTests };
}

// The budget keeps its wording (the CI gate reads it); the PR ceiling names itself and its source.
function overText(r, kind, value, source) {
  return r.mode === "ceiling"
    ? `over the PR ${kind}ceiling of ${value} (${source}): a PR is one purpose, one card: partition it`
    : `over the ${kind}limit of ${value}: partition it`;
}

function report(r, logger) {
  const { codeNet, testNet, base, limit, testLimit, exempt } = r;
  const code = `${codeNet} net line(s) of code${budgetNote(codeNet, r.codeBudget)}`;
  const tests = `${testNet}${budgetNote(testNet, r.testBudget)}`;
  const say = (line) => (r.block ? logger.error(line) : logger.warn(line));
  if (r.overCode) say(`pr-size: the branch adds ${code} against ${base}, ${overText(r, "", limit, r.source)}`);
  if (r.overTests) say(`pr-size: the branch adds ${tests} net line(s) of tests against ${base}, ${overText(r, "test ", testLimit, r.testSource)}`);
  if (r.over) return;
  logger.info(`pr-size: ${code} (limit ${limit}) and ${tests} of tests (limit ${testLimit}) against ${base}, as the CI gate counts them (${exempt} exempt)`);
}

export async function prSizeCommand({ config, logger = console, flags = {} }) {
  const projectDir = config?.projectDir || process.cwd();
  const limits = limitsOf(flags, { projectDir, config });
  const s = await branchSize({ projectDir, base: flags.base || baseBranchFrom({ config, projectDir }) });
  const result = judge(s, limits);
  if (flags.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else report(result, logger);
  return result;
}
