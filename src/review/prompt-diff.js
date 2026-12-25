/**
 * KJC-BUG-0347 (#2101): the diff a reviewer or Solomon READS. A generated file
 * (lockfile, build output, snapshot) enters as one summary line instead of its
 * thousands of lines: the reviewer kept losing the real hunks behind a 4800-line
 * package-lock.json, and Solomon's prompt blew the argument limit (E2BIG).
 * The verdict still binds to the full diff; this only shapes the prompt.
 * HU-5881: only a LARGE generated section is summarized. A small one (a +4/-4
 * uv.lock bump) stays whole: when the lockfile is the whole change, summarizing
 * it left the reviewer an empty diff and the PR could never be approved.
 */
import { isGenerated } from "./loc-budget.js";
import { DIFF_CLIP_CHARS } from "../prompts/diff-clip.js";

const HEADER = /^diff --git a\/(.+?) b\/(.+)$/;
const sectionsOf = (diff) => String(diff).split(/(?=^diff --git )/m);
const fileOf = (sec) => sec.split("\n", 1)[0].match(HEADER)?.[2];
const summaryPrefix = (file) => `# ${file}: generated file, `;
export const MAX_GENERATED_CHANGED_LINES = 200;
// HU-5881: a section kept whole fits one reviewer prompt; a longer line would be left out
// unreviewed. Bytes are never fewer than the characters the review batches count.
export const MAX_GENERATED_SECTION_BYTES = DIFF_CLIP_CHARS;

/** HU-5881: few changed lines is not small enough: one minified line can hold hundreds of kilobytes (E2BIG). */
const smallEnough = (sec, changedLines) =>
  changedLines <= MAX_GENERATED_CHANGED_LINES && Buffer.byteLength(sec) <= MAX_GENERATED_SECTION_BYTES;

// HU-5884: a big lockfile summarized to one line left a lockfile-only diff nothing to judge. Its changed
// lines stay, each run after its owner, the line that names the package: at most 120 lines of 160 chars and
// no more than one reviewer prompt holds (a larger section batchDiff leaves out unreviewed).
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock|Cargo\.lock|Gemfile\.lock|composer\.lock|go\.sum|Pipfile\.lock)$/;
const MAX_EXCERPT_LINES = 120;
const MAX_EXCERPT_LINE_CHARS = 160;
// Cargo.lock, poetry.lock, uv.lock and composer.lock name a package in a field beside its version.
const NAME_FIELD = /^\s*"?name"?\s*[=:]/;
// A changed line as the summary counts them: never a ---/+++ file header.
const isChange = (line) => /^(\+(?!\+\+)|-(?!--))/.test(line);
const indentOf = (text) => text.length - text.trimStart().length;
const hunkText = (header) => header.match(/^@@ [^@]+ @@ ?(.*)$/)?.[1] ?? "";
const leftOutNote = (count) => `# ${count} more changed lines left out`;

/**
 * The owner of the run of changes at `start`: the nearest line above it in its hunk (its header's text included)
 * less indented, or a `name` field beside it; -1 if none (go.sum names the package on the changed line itself).
 */
function ownerOf(lines, start, hunk) {
  const depth = indentOf(lines[start].slice(1));
  for (let i = start - 1; i >= hunk; i--) {
    const text = i === hunk ? hunkText(lines[i]) : lines[i].slice(1);
    if (lines[i].startsWith("\\") || !text.trim()) continue;
    const at = indentOf(text);
    if (at < depth || (at === depth && NAME_FIELD.test(text))) return i;
  }
  return -1;
}

/** Every changed line of the hunks, each run of them after its owner, printed once as a context line. */
function* excerptEntries(lines) {
  const shown = new Set();
  let hunk = -1;
  for (const [i, line] of lines.entries()) {
    if (line.startsWith("@@")) hunk = i;
    if (hunk < 0 || !isChange(line)) continue;
    const owner = isChange(lines[i - 1]) ? -1 : ownerOf(lines, i, hunk);
    if (owner >= 0 && !isChange(lines[owner]) && !shown.has(owner)) {
      shown.add(owner);
      yield { text: owner === hunk ? ` ${hunkText(lines[hunk])}` : lines[owner], change: false };
    }
    yield { text: line, change: true };
  }
}

/** A large lockfile's excerpt in `room` chars: never an owner without its change, then how many `changed` lines it left out. */
function lockfileExcerpt(lines, changed, room) {
  const budget = room - leftOutNote(changed).length - 1;
  const kept = [];
  let size = 0;
  for (const entry of excerptEntries(lines)) {
    const text = entry.text.slice(0, MAX_EXCERPT_LINE_CHARS);
    if (kept.length === MAX_EXCERPT_LINES || size + text.length + 1 > budget) break;
    kept.push({ ...entry, text });
    size += text.length + 1;
  }
  if (kept.at(-1)?.change === false) kept.pop();
  const left = changed - kept.filter((entry) => entry.change).length;
  const out = kept.map((entry) => `${entry.text}\n`).join("");
  return out && left > 0 ? `${out}${leftOutNote(left)}\n` : out;
}

/**
 * @param {string} diff unified diff
 * @param {Iterable<string>} [extra] more files to summarize: what the repo marks generated (HU-4976)
 * @returns {string}
 */
export function summarizeGeneratedFiles(diff, extra = []) {
  const marked = new Set(extra);
  let changed = false;
  const out = sectionsOf(diff).map((sec) => {
    const file = fileOf(sec);
    if (!file || !(isGenerated(file) || marked.has(file))) return sec;
    const lines = sec.split("\n");
    const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
    if (smallEnough(sec, added + removed)) return sec;
    changed = true;
    const summary = `diff --git a/${file} b/${file}\n${summaryPrefix(file)}+${added} -${removed} lines, contents left out of this prompt\n`;
    // HU-5881's 100 KB line: a lockfile line longer than a prompt is minified, and 160 chars of it say nothing.
    const lineByLine = LOCKFILE.test(file) && lines.every((line) => line.length <= DIFF_CLIP_CHARS);
    return lineByLine ? summary + lockfileExcerpt(lines, added + removed, DIFF_CLIP_CHARS - summary.length) : summary;
  });
  return changed ? out.join("") : diff;
}

/**
 * HU-6113: the files of `marked` whose section in `text` keeps its contents, not the one-line summary.
 * @param {string} text the diff as one prompt shows it (after summarizeGeneratedFiles)
 * @param {Iterable<string>} [marked] what the base branch marks generated
 * @returns {string[]}
 */
export function keptMarkedFiles(text, marked = []) {
  const wanted = new Set(marked);
  const kept = new Set();
  for (const sec of sectionsOf(text)) {
    const file = fileOf(sec);
    if (wanted.has(file) && !sec.split("\n", 2)[1]?.startsWith(summaryPrefix(file))) kept.add(file);
  }
  return [...kept];
}
