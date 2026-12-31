/**
 * HU-6355: git's merge driver for CHANGELOG.md while kj pr brings the base in. argv: <log> %O %A %B %P and "merge" or "rebase".
 * The result goes to %A; exit 1 leaves git's conflict, and 255 is an error: above 128 git (2.42 on) stops the merge as failed, not as a conflict.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { addedEntries, bareHeadings, holds, insertEntries, leftUnreleased, linesOf, publishesVersion } from "./changelog-merge.js";

const [log, ancestor, ours, theirs, path, mode] = process.argv.slice(2);
// latin1 turns each byte into one character and back: the file keeps its bytes, whatever its encoding.
const read = (file) => linesOf(readFileSync(file, "latin1"));
const write = (file, lines) => writeFileSync(file, lines.join("\n"), "latin1");

/** git's result. A status above `last`, the highest one that is an answer, throws: nothing goes on from what git could not do. */
function git(args, last) {
  const res = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.status === null || res.status > last) throw new Error(`git ${args[0]} failed: ${res.stderr || res.error?.message || res.signal}`);
  return res;
}

/** git's own merge of two texts that come from `common`, left in %A: true when it finds no conflict. */
function mergeFile(mine, common, yours) {
  for (const [file, lines] of [[ours, mine], [ancestor, common], [theirs, yours]]) write(file, lines);
  return git(["merge-file", "-L", "ours", "-L", "base", "-L", "theirs", ours, ancestor, theirs], 127).status === 0;
}

/** The indexes of the lines `to` takes out of `from` and of those it adds. An entry goes to git as one line: no diff cuts it in two. */
function changes(from, to) {
  const files = [`${log}.from`, `${log}.to`];
  for (const [i, lines] of [from, to].entries()) write(files[i], [...lines.map((line) => line.replaceAll("\n", "\0")), ""]);
  const options = ["--text", "--no-color", "--no-ext-diff", "--no-textconv", "--no-indent-heuristic", "--minimal", "-U0", "--inter-hunk-context=0"];
  const hunks = [...git(["diff", "--no-index", ...options, ...files], 1).stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)];
  const indexes = (at) => new Set(hunks.flatMap((hunk) => Array.from({ length: Number(hunk[at + 1] ?? 1) }, (_, i) => Number(hunk[at]) - 1 + i)));
  return [indexes(1), indexes(3)];
}

/** True when %A is left merged, false when it is left with the marks of a conflict. */
function merge() {
  // In a rebase %A is what the earlier commits left, no text of either side: each one merges the branch up to it ("theirs") with the base anew,
  // from the two texts git gave the first one. They are kept: read from a revision, a file that a side moved would be missing at this path.
  const [start, onto] = ["start", "onto"].map((end) => `${log}.${end}/${path}`);
  if (mode === "rebase") for (const [file, kept] of [[ancestor, start], [ours, onto]]) cpSync(file, kept, { force: false });
  const [from, branch, base] = (mode === "rebase" ? [start, theirs, onto] : [ancestor, ours, theirs]).map(read);
  const [[gone, added], [baseGone, baseAdded]] = [changes(from, branch), changes(from, base)];
  const publishes = (lines, indexes) => publishesVersion(lines, [...indexes].filter((i) => !from.includes(lines[i])));
  const [entries, headings] = [addedEntries(branch, added), bareHeadings(branch, added)];
  const clean = mergeFile(branch, from, base);
  // What the branch adds to Unreleased, or takes out of it, changes no version the base has published since.
  const touched = [...entries, ...headings, ...addedEntries(from, gone), ...bareHeadings(from, gone)];
  if (clean && !(publishes(base, baseAdded) && leftUnreleased(read(ours), touched))) return true;
  // A file both sides created (`from` is empty) has no entries to tell from the rest. And only entries are placed: a heading the
  // branch added with none below it would be lost in silence, unless the base has it in that same version.
  const onlyAdded = from.length > 1 && gone.size === 0 && (clean || baseGone.size === 0) && !publishes(branch, added)
    && headings.every((heading) => holds(base, heading));
  const result = onlyAdded ? insertEntries(base, entries, new Set([...baseAdded].map((i) => base[i]))) : null;
  // A stop where git saw no conflict: from nothing in common, it marks where its merge and the base differ, the lines the person is told.
  if (!result) return clean && mergeFile(read(ours), [], base);
  write(ours, result);
  if (!clean) appendFileSync(log, `${path}\n`);
  return true;
}

try {
  process.exitCode = merge() ? 0 : 1;
} catch (err) {
  process.stderr.write(`${path}: ${err.message.trim()}\n`);
  process.exitCode = 255;
}
