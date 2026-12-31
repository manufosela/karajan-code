/**
 * HU-6257: how to split a staged diff the size gate refused, in whole files. Pure: no git.
 * Each test goes with the staged source it tests (told by its name), then groups are taken
 * greedily by path while both budgets hold. A file over a limit by itself (even with the files that
 * take lines out, which go in the first commit anyway) cannot be split by files.
 * HU-6364: with `promptFits`, a part also fits the reviewer prompts; the files that add nothing count
 * for them, grouped with their source or tests as the others are, and are taken first.
 */

import { countsTowardBudget, isTestFile } from "./loc-budget.js";

const baseName = (file) => file.slice(file.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");

/** The name a test file tests: its base name without the affixes test files have. */
const subjectOf = (file) => baseName(file)
  .replace(/^test_/i, "")
  .replace(/(\.test|\.spec|_test|_spec|Tests?|Specs?)$/, "")
  .toLowerCase();

const dirsOf = (file) => file.split("/").slice(0, -1);
const sharedDirs = (a, b) => { const set = new Set(dirsOf(b)); return dirsOf(a).filter((d) => set.has(d)).length; };

/** The staged source a test is named for: the one whose folders it shares most, the first by path on a tie. */
function sourceOfTest(test, sources) {
  const named = sources.filter((s) => subjectOf(s.file) === subjectOf(test.file));
  return named.reduce((best, s) => (best === null || sharedDirs(test.file, s.file) > sharedDirs(test.file, best.file) ? s : best), null);
}

function groupsOf(files) {
  const tests = files.filter((f) => isTestFile(f.file));
  const sources = files.filter((f) => !isTestFile(f.file));
  const groups = new Map(sources.map((s) => [s.file, [s]]));
  // HU-6364: a doc or an image named as the source is not what the test tests.
  const code = sources.filter((s) => !s.binary && countsTowardBudget(s.file));
  const orphans = [];
  for (const test of tests) {
    const source = sourceOfTest(test, code);
    if (source) groups.get(source.file).push(test);
    else orphans.push([test]);
  }
  return [...groups.values(), ...orphans].toSorted((a, b) => a[0].file.localeCompare(b[0].file));
}

const sum = (group, key) => group.reduce((total, f) => total + f[key], 0);

/** Whether a first commit holding `taken` can also hold `group`, within both limits. */
const fits = (taken, group, { limit, testLimit }) => sum([...taken, ...group], "code") <= limit && sum([...taken, ...group], "tests") <= testLimit;

/** The files over a limit by themselves: those that do not fit even with the `free` ones, which go in the first commit anyway. */
function tooBigOf(files, free, { limit, testLimit }) {
  const freeCode = sum(free, "code");
  const freeTests = sum(free, "tests");
  return files.flatMap(({ file, code, tests }) => [
    code + freeCode > limit && { file, net: code, limit },
    tests + freeTests > testLimit && { file, net: tests, limit: testLimit },
  ].filter(Boolean));
}

const paths = (list) => list.map((f) => f.file).toSorted((a, b) => a.localeCompare(b));

/**
 * @param {{file: string, code: number, tests: number, binary?: boolean}[]} files budget lines by language, code and tests apart
 * @param {{limit: number, testLimit: number, promptFits?: (paths: string[]) => boolean}} limits
 * @returns {{tooBig: {file: string, net: number, limit: number}[], unread: string[]} | {first: string[], rest: string[]}} unread: what the prompts cannot hold even alone
 */
export function splitProposal(files, limits) {
  const { promptFits } = limits;
  const unread = promptFits ? paths(files.filter((f) => !promptFits([f.file]))) : [];
  // The files that take lines out (or add none) go in the first commit anyway.
  const free = files.filter((f) => f.code <= 0 && f.tests <= 0);
  const tooBig = tooBigOf(files, free, limits);
  if (tooBig.length || unread.length) return { tooBig: tooBig.toSorted((a, b) => a.file.localeCompare(b.file)), unread };
  const taken = promptFits ? [] : [...free];
  const seeded = taken.length;
  const left = [];
  const adds = (group) => group.some((f) => !free.includes(f));
  const groups = groupsOf(files.filter((f) => !taken.includes(f))).toSorted((a, b) => adds(a) - adds(b));
  const canTake = (part) => fits(taken, part, limits) && (!promptFits || promptFits(paths([...taken, ...part])));
  for (const group of groups) {
    // A group that does not fit whole is broken into its files, only while the first commit is still empty.
    const parts = taken.length === seeded && !canTake(group) ? group.map((f) => [f]) : [group];
    for (const part of parts) (canTake(part) ? taken : left).push(...part);
  }
  return { first: paths(taken), rest: paths(left) };
}
