/**
 * HU-6257: how to split a staged diff the size gate refused, in whole files. Pure: no git.
 * Each test goes with the staged source it tests (told by its name), then groups are taken
 * greedily by path while both budgets hold. A file over a limit by itself (even with the files that
 * take lines out, which go in the first commit anyway) cannot be split by files.
 */

import { isTestFile } from "./loc-budget.js";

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
  const orphans = [];
  for (const test of tests) {
    const source = sourceOfTest(test, sources);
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

/**
 * @param {{file: string, code: number, tests: number}[]} files budget lines by language, code and tests apart
 * @param {{limit: number, testLimit: number}} limits
 * @returns {{tooBig: {file: string, net: number, limit: number}[]} | {first: string[], rest: string[]}}
 */
export function splitProposal(files, limits) {
  // The files that take lines out (or add none) go in the first commit anyway.
  const free = files.filter((f) => f.code <= 0 && f.tests <= 0);
  const tooBig = tooBigOf(files, free, limits);
  if (tooBig.length) return { tooBig: tooBig.toSorted((a, b) => a.file.localeCompare(b.file)) };
  const taken = [...free];
  const left = [];
  for (const group of groupsOf(files.filter((f) => !free.includes(f)))) {
    // A group that does not fit whole is broken into its files, only while the first commit is still empty.
    const parts = taken.length === free.length && !fits(taken, group, limits) ? group.map((f) => [f]) : [group];
    for (const part of parts) (fits(taken, part, limits) ? taken : left).push(...part);
  }
  const paths = (list) => list.map((f) => f.file).toSorted((a, b) => a.localeCompare(b));
  return { first: paths(taken), rest: paths(left) };
}
