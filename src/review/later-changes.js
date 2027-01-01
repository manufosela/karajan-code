/**
 * HU-6379: what the history check (history-check.js) is shown of the commits after an earlier one when they merge the base. What the base
 * brings may fix a finding too, so leaving all of it out would keep a fixed defect blocking; sending all of it would be a review of the base.
 * So a file the base changed goes whole when it is related to the earlier commit: that commit changed it too, names it, or is named by what
 * changed in it. Any other one is only named, so the reviewer knows it changed, with what was changed in it by hand when there is any.
 */
import path from "node:path/posix";
import { splitByFile } from "./diff-batches.js";
import { sectionPaths } from "./diff-facts.js";

/** Files known by the name of their folder. */
const FOLDER_FILES = new Set(["index", "__init__", "mod"]);

const LEFT_OUT = "(a merge of the base changed this file; what may come from the base is left out here)";

/** The words an import or a mention of `file` has to hold: its name without the extension, or its folder's. */
function nameWords(file) {
  const { name, dir } = path.parse(file);
  const known = FOLDER_FILES.has(name) && dir ? path.basename(dir) : name;
  return known.split(".").filter(Boolean);
}

/** The words of the lines a diff adds or removes. */
function changedWords(diff) {
  const lines = diff.split("\n").filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line));
  return new Set(lines.flatMap((line) => line.slice(1).split(/[^\p{L}\p{N}_-]+/u)));
}

const names = (words, file) => nameWords(file).every((word) => words.has(word));

const isChange = ({ line }) => /^[+-]/.test(line);

/** A hunk's lines, each with its number in the old file (`was`) and in the new one (`at`); in the one that lacks it, the next line's. */
function numberedLines(hunk) {
  const [old, lines, from, count] = /-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(hunk).slice(1).map((number) => Number(number ?? 1));
  let [was, at] = [old + Math.max(lines, 1), from + Math.max(count, 1)]; // right after the hunk; its header gives a file with no line in it the line before
  return hunk.split(/\n(?!\\)/).toReversed().map((line) => {
    if (/^[- ]/.test(line)) was -= 1;
    if (/^[+ ]/.test(line)) at -= 1;
    return { line, was, at };
  }).toReversed();
}

/** One file's diff cut at each hunk (a large lockfile has none, summarizeGeneratedFiles): what comes before the first one, then the lines of each (numberedLines). */
const cutAtHunks = (text) => text.replace(/\n$/, "").split(/\n(?=@@ )/).map((part, i) => (i === 0 ? part : numberedLines(part)));

/** A hunk without the lines `isLeftOut` tells, cut at each of them: every part goes under a header of its own, so no line is read with another's number. */
function cutAtLeftOut([head, ...lines], isLeftOut) {
  const kept = lines.map((one, i) => ({ ...one, i })).filter((one) => !isLeftOut(one));
  return [...Map.groupBy(kept, ({ i }, n) => i - n)].flatMap(([leftOut, part]) => { // the lines with as many left out before them are one part
    const [old, now] = [/^[- ]/, /^[+ ]/].map((side) => part.filter(({ line }) => side.test(line)).length);
    const [{ was, at }] = part;
    const header = `@@ -${old > 0 ? was : was - 1},${old} +${now > 0 ? at : at - 1},${now} @@`;
    return [{ line: leftOut === 0 ? head.line.replace(/^@@ [^@]+ @@/, header) : header }, ...part];
  });
}

/** What a line of a file's diff, before its hunks, tells was changed: the file's mode, or its path (created, deleted or renamed). */
const FILE_CHANGES = [/^(old|new|new file) mode /, /^((new|deleted) file mode|similarity index|rename) /];
const fileChanges = (line) => FILE_CHANGES.filter((change) => change.test(line));

/** A file's diff whose lines have no number to be told by: a binary file's, or a large generated one's (summarizeGeneratedFiles). */
const UNNUMBERED = /^(Binary files |# .+: generated file, )/m;

/**
 * What was changed by hand in a file the base changed too: the changes of its `net` diff that `hand`, the same file in `byHand` ("" when it is not there),
 * makes as well. They are read from the net diff, so a fix a later merge took out again, which the end of the range lacks, is never shown as one. The base
 * may make the same change elsewhere in the file, so a line is told by its number, never by its text alone. An added one has the same number in both, as
 * they end at the same file. A removed one is followed through `brought`, the file's diff from where `net` starts to where `hand` does, to the number it
 * has there; with no hunk in `brought`, it is told by its place in the new file. A hunk left with none is dropped; a change of the file's mode or path is
 * told with hunks or without them. When the lines cannot be told (UNNUMBERED), `hand` goes as it is.
 */
function changedByHand(net, hand, brought) {
  if (hand && [net, hand].some((diff) => UNNUMBERED.test(diff))) return hand.trimEnd();
  const [header, ...hunks] = cutAtHunks(net);
  const [made, base] = [hand, brought].map((diff) => cutAtHunks(diff).slice(1).flat());
  const left = Map.groupBy(made.filter(isChange).flatMap(({ line, was, at }) => [`old ${was}${line}`, `new ${at}${line}`]), (key) => key);
  let [next, last] = [0, { line: "", was: 0, at: 0 }]; // the last line of `brought` up to the one asked for; they are asked for in order, so it is read once
  const followed = (was) => { // null when the base removes it; outside the hunks of `brought`, it moves as far as the line before it
    for (; base[next]?.was <= was; next += 1) last = base[next];
    return last.was === was && last.line.startsWith("-") ? null : was + last.at - last.was;
  };
  const keyOf = ({ line, was, at }) => (line.startsWith("-") && base.length > 0 ? `old ${followed(was)}${line}` : `new ${at}${line}`);
  const isLeftOut = (one) => isChange(one) && !left.get(keyOf(one))?.pop();
  const shown = hunks.map((hunk) => cutAtLeftOut(hunk, isLeftOut)).filter((hunk) => hunk.some(isChange));
  const [name, ...details] = header.split("\n");
  const byHand = new Set(hand.split("\n").flatMap(fileChanges));
  const told = details.filter((line) => (fileChanges(line).length > 0 ? fileChanges(line).some((change) => byHand.has(change)) : shown.length > 0));
  return [name, ...told, ...shown.flat().map(({ line }) => line)].join("\n");
}

/** A diff's sections by the path each file had before it; of the two of one that changes type (a file made a link, say), the one that deletes it. */
const byOldPath = (diff) => new Map(splitByFile(diff).toReversed().map(({ text }) => [sectionPaths(text)[0], text]));

/**
 * @param {{own: string, net: string, byHand: string, brought?: string}} diffs `own` is the earlier commit's own diff; `net` goes from that commit to
 *   the end of the range, `brought` from it to git's automatic merge with what the base brings (rangeBaseline's tree), and `byHand` from there to the end
 * @returns {string} the diff to check a finding of that commit against
 */
export function laterChanges({ own, net, byHand, brought = "" }) {
  const ownFiles = splitByFile(own).map(({ file }) => file);
  const ownWords = changedWords(own);
  const handText = new Map(splitByFile(byHand).map(({ file, text }) => [file, text]));
  const [handFrom, broughtFrom] = [byHand, brought].map(byOldPath);
  const related = (paths, text) => {
    if (paths.some((file) => ownFiles.includes(file) || names(ownWords, file))) return true;
    const words = changedWords(text);
    return ownFiles.some((ownFile) => names(words, ownFile));
  };
  return splitByFile(net).map(({ file, text }) => {
    const paths = sectionPaths(text); // a renamed file has two
    const base = broughtFrom.get(paths[0]) ?? "";
    // A file the end of the range lacks is in `byHand` by the path the base left it at.
    const hand = (/^deleted file mode /m.test(text) ? handFrom.get(sectionPaths(base || text).at(-1)) : handText.get(file)) ?? "";
    if (hand.trimEnd() === text.trimEnd() || related(paths, text)) return text;
    return `${changedByHand(text, hand, base)}\n${LEFT_OUT}`;
  }).join("\n");
}
