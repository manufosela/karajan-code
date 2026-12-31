/**
 * KJC-TSK-0910 — `kj pr-size`: the branch's size while it is being written,
 * with the SAME budget the CI gate applies (loc-budget.js). It counts what is
 * committed, what is not yet, and new files not yet added, against the merge
 * base with the base branch, so the Sentinel can warn before the gate blocks.
 */
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { baseBranchFrom } from "../config/base-branch.js";
import { isKjOwnFile, pendingSeal, repoPrefix } from "../harden/pending-seal.js";
import { commitSizeLimit } from "../review/commit-budget.js";
import { budgetNote } from "../review/language-budget.js";
import { linguistGenerated } from "../review/linguist-generated.js";
import { budgetedAdded, weighedNet, countLines, movedLines, parseNumstat } from "../review/loc-budget.js";
import { prSizeLimit } from "../review/pr-requirements.js";
import { rangeCommits, remergedTree } from "../review/range-commits.js";
import { runCommand } from "../utils/process.js";

// A moved file is read whole (commitSize): past Node's default 1 MiB buffer git's output would throw ENOBUFS.
const git = (projectDir, args) =>
  execFileSync("git", ["-C", projectDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });

// The base branch's ref, origin's first, and HEAD's merge base with it.
function resolveBase(projectDir, base) {
  for (const ref of [`origin/${base}`, base]) {
    try { return { ref, from: git(projectDir, ["merge-base", "HEAD", ref]).trim() }; } catch { /* try the next ref */ }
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
  const { from } = resolveBase(projectDir, base);
  return { ...(await workingSize(projectDir, from, new Set(exclude))), base };
}

/** HU-6282: the work not committed yet (staged, unstaged and new files, kj's own aside), weighed as the CI gate weighs it. */
export const uncommittedSize = (projectDir) => workingSize(projectDir, "HEAD", new Set());

// HU-6213: the pending seal-only files no commit of from..HEAD touched: a branch commit that changed one keeps it in the
// count, also when a later commit put it back (the range's commits are read, not the diff between its two ends). Named
// from projectDir, as the record names them: --relative has git log name them so too, and --no-show-signature keeps the
// gpg lines of a user's log.showSignature out of the names.
function uncommittedSeal(projectDir, from) {
  const pending = pendingSeal(projectDir);
  if (!pending.length) return new Set();
  const touched = git(projectDir, ["--literal-pathspecs", "log", "--relative", "--no-show-signature", "--no-renames", "--name-only", "--format=", "-z", `${from}..HEAD`, "--", ...pending]);
  const committed = new Set(touched.split("\0").filter(Boolean));
  return new Set(pending.filter((file) => !committed.has(file)));
}

// Working tree against `from`: committed and uncommitted together, new files included. HU-6213: the seal-only files
// kj harden wrote and nobody committed are the installation's, not the branch's; a committed one counts as always.
// git diff names them from the repository's root (--no-relative, whatever the user's diff.relative), ls-files from
// projectDir: each is matched on its own base.
async function workingSize(projectDir, from, exclude) {
  const seal = uncommittedSeal(projectDir, from);
  const prefix = seal.size ? repoPrefix(projectDir) : "";
  const skip = exclude.union(new Set([...seal].map((file) => `${prefix}${file}`)));
  const rows = parseNumstat(git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "--no-relative", "-M", "--numstat", "-z", from])).filter((r) => !skip.has(r.to));
  // New files not yet added are where a branch grows while it is written. HU-6213: not those kj keeps under .karajan/
  // (its rules, its lock), which count once staged or committed; a seal-only one there is judged by `seal`.
  for (const file of git(projectDir, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter((f) => f && !exclude.has(f) && !seal.has(f) && !isKjOwnFile(f))) {
    let text;
    try { text = readFileSync(join(projectDir, file), "utf8"); } catch { continue; }
    if (text.includes("\0")) continue; // binary
    rows.push({ added: countLines(text), removed: 0, from: file, to: file });
  }
  // The diff is against the working tree, so a file moved out of an exempt path is counted from disk.
  return measure(projectDir, rows, async (path) => readFileSync(join(projectDir, path), "utf8"));
}

// KJC-BUG-0544: the attributes decide what the repo marks linguist-generated: the work tree's, or with
// `source` (HU-5933) those of the commit measured, so a later commit cannot exempt an earlier one's files.
// KJC-BUG-0434: `net` is what the CI gate and the policy measure; `added` stays for its readers.
async function measure(projectDir, rows, read, source) {
  const generated = linguistGenerated(rows.map((r) => r.to), { cwd: projectDir, source });
  const linesOf = await movedLines(rows, read, generated);
  const { net, codeNet, testNet, codeBudget, testBudget } = weighedNet(rows, linesOf, generated);
  return { ...budgetedAdded(rows, linesOf, generated), net, codeNet, testNet, codeBudget, testBudget };
}

// HU-5933: a commit against its parent; a merge against git's automatic merge of its parents (range-commits.js),
// so a clean merge adds nothing and a conflict's resolution, or a line written in the merge, adds its own.
async function commitSize(projectDir, { sha, parent, merge, extraParents }) {
  const before = merge ? await remergedTree((args) => runCommand("git", ["-C", projectDir, ...args]), sha, extraParents) : parent;
  const rows = parseNumstat(git(projectDir, ["diff", SUBMODULE_DIFF_ARG, "-M", "--numstat", "-z", before, sha]));
  return measure(projectDir, rows, async (path) => git(projectDir, ["show", `${sha}:${path}`]), sha);
}

/** HU-6393: the size of each commit of base..head, merges included, oldest first: `{ short, merge, codeNet, testNet, ... }`. */
export async function commitSizes({ projectDir = process.cwd(), base = "main", head = "HEAD" } = {}) {
  const { ref } = resolveBase(projectDir, base);
  const commits = await rangeCommits(async (args) => git(projectDir, args), `${ref}..${head}`);
  const sizes = [];
  for (const commit of commits) sizes.push({ short: commit.short, merge: commit.merge, ...(await commitSize(projectDir, commit)) });
  return sizes;
}

const worst = (units, key) => Math.max(0, ...units.map((u) => u[key]));
const total = (units, key) => units.reduce((sum, u) => sum + u[key], 0);

/**
 * HU-5933 (ADR 0090): one task is one PR, with as many commits as needed, so the budget is each
 * commit's, merges included (then what is not committed yet), never the PR's total. Reports the
 * biggest unit per budget. The commits are HEAD's not on the base branch, not the merge base's
 * descendants: one the base already has, merged into the branch or criss-cross, is not the PR's.
 */
export async function perCommitSize({ projectDir = process.cwd(), base = "main" } = {}) {
  const commits = await commitSizes({ projectDir, base });
  const units = [...commits, await workingSize(projectDir, "HEAD", new Set())];
  const peak = Object.fromEntries(["net", "codeNet", "testNet", "codeBudget", "testBudget"].map((k) => [k, worst(units, k)]));
  return { added: total(units, "added"), exempt: total(units, "exempt"), testAdded: total(units, "testAdded"), ...peak, base, commits: commits.length };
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
  const base = flags.base || baseBranchFrom({ config, projectDir });
  // A budget (CI, flags) is judged per commit; the PR ceiling (no flag) is the whole branch's.
  const s = limits.mode === "budget" ? await perCommitSize({ projectDir, base }) : await branchSize({ projectDir, base });
  const result = judge(s, limits);
  if (flags.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else report(result, logger);
  return result;
}
