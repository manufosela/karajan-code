/**
 * HU-6364: whether a part of a staged diff fits the reviewer prompts a review has, measured on the
 * text the reviewer would be shown (generated files and large lockfiles summarized).
 */
import { DIFF_CLIP_CHARS } from "../prompts/diff-clip.js";
import { batchDiff, MAX_REVIEW_BATCHES } from "./diff-batches.js";
import { summarizeGeneratedFiles } from "./prompt-diff.js";

/** Whether batchDiff leaves no file of the text out within MAX_REVIEW_BATCHES prompts. */
export const fitsPrompts = (text) => !batchDiff(text, { limit: DIFF_CLIP_CHARS, maxBatches: MAX_REVIEW_BATCHES }).coverage.truncated;

/** The prompts the whole text takes, with no cap. */
export const promptsNeeded = (text) => batchDiff(text, { limit: DIFF_CLIP_CHARS, maxBatches: Number.POSITIVE_INFINITY }).batches.length;

/**
 * Each file's section as a prompt shows it, a rename with both of its paths. One git at a time: a diff can hold thousands of files.
 * @param {{file: string, from?: string}[]} files
 * @param {{read: (extra: string[]) => Promise<string>, summarized: string[]}} view
 * @returns {Promise<Map<string, string>>}
 */
export async function sectionsByFile(files, { read, summarized }) {
  const sections = new Map();
  for (const { file, from } of files) {
    const specs = [...new Set([from ?? file, file])].map((path) => `:(top,literal)${path}`);
    sections.set(file, summarizeGeneratedFiles(await read(["--", ...specs]), summarized));
  }
  return sections;
}

/** Whether the files of `paths` fit the prompts together, in the order of `sections` (git's): how they are packed depends on it. */
export const partFits = (sections) => (paths) => {
  const part = new Set(paths);
  return fitsPrompts([...sections].filter(([file]) => part.has(file)).map(([, text]) => text).join("\n"));
};
