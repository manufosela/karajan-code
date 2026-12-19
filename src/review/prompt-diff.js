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
export const MAX_GENERATED_CHANGED_LINES = 200;
// HU-5881: a section kept whole fits one reviewer prompt; a longer line would be left out
// unreviewed. Bytes are never fewer than the characters the review batches count.
export const MAX_GENERATED_SECTION_BYTES = DIFF_CLIP_CHARS;

/** HU-5881: few changed lines is not small enough: one minified line can hold hundreds of kilobytes (E2BIG). */
const smallEnough = (sec, changedLines) =>
  changedLines <= MAX_GENERATED_CHANGED_LINES && Buffer.byteLength(sec) <= MAX_GENERATED_SECTION_BYTES;

/**
 * @param {string} diff unified diff
 * @param {Iterable<string>} [extra] more files to summarize: what the repo marks generated (HU-4976)
 * @returns {string}
 */
export function summarizeGeneratedFiles(diff, extra = []) {
  const marked = new Set(extra);
  const sections = String(diff).split(/(?=^diff --git )/m);
  let changed = false;
  const out = sections.map((sec) => {
    const file = sec.split("\n", 1)[0].match(HEADER)?.[2];
    if (!file || !(isGenerated(file) || marked.has(file))) return sec;
    const lines = sec.split("\n");
    const added = lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length;
    const removed = lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length;
    if (smallEnough(sec, added + removed)) return sec;
    changed = true;
    return `diff --git a/${file} b/${file}\n# ${file}: generated file, +${added} -${removed} lines, contents left out of this prompt\n`;
  });
  return changed ? out.join("") : diff;
}
