// HU-5708: kj review --staged judges each diff against the branch card's signed pair notebook contract.
import { notebookContractSection } from "../test/notebook-contract.js";
import { appendProposedItems } from "../notebook/proposed-items.js";

const JUDGE_AGAINST_CONTRACT = [
  "Judge the diff against this signed contract. Add a \"contract\" field to every blocking issue:",
  "\"inside\" when the diff breaks one of the contract's items, \"outside\" when it is a corner case the contract does not cover.",
].join("\n");

/** The id the card's notebook is filed under: its HU's own id, as kj notebook names it; the branch's ref only for a card with no HU (external-only). */
const notebookIdOf = (card) => card.huId ?? card.ref;

/**
 * The contract block for the reviewer's task, or null when the branch card has no signed notebook (kj reviews as before).
 * @param {{projectDir: string, card: {ref?: string, huId?: string, tier?: string|null}|null, logger: {info: Function, warn: Function}}} args
 * @returns {string|null}
 */
export function reviewContractNote({ projectDir, card, logger }) {
  if (!card?.ref) return null;
  const section = notebookContractSection({ projectDir, card: { huId: notebookIdOf(card), tier: card.tier ?? undefined }, logger });
  return section === null ? null : `${section}\n${JUDGE_AGAINST_CONTRACT}`;
}

const CONTRACT_MARKS = new Map([["inside", " (inside the contract)"], ["outside", " (outside the contract)"]]);

/** What the reviewer said of a finding, as a person reads it after the finding: empty when the review had no contract. */
export const contractMark = (issue) => CONTRACT_MARKS.get(issue.contract) ?? "";

const isText = (value) => typeof value === "string" && value.trim() !== "";

/** A finding as one proposed item: its whitespace, newlines included, collapsed, so it never opens a section of its own; its fields checked first, as require_schema off lets any shape through. */
const proposalOf = (issue) => {
  const what = [issue.description, issue.id].find(isText);
  if (!what || (issue.file != null && typeof issue.file !== "string") || (issue.line != null && !Number.isInteger(issue.line))) throw new Error("a finding outside the contract has no description or id in text, or a file or line that is not one");
  const where = issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ""})` : "";
  return `${what}${where}`.replaceAll(/\s+/g, " ").trim();
};

/**
 * Appends the blocking findings outside the contract to the card's notebook, for the next kj notebook run to agree.
 * One try, no retry: when kj notebook holds the card, the review says so and its verdict stands.
 * @param {{projectDir: string, card: {ref: string, huId?: string}, issues?: Array<{contract?: string}>}} args
 * @returns {string|null} what the review says of it (the items proposed, why none was saved, or why kj left the card's lock); null when nothing new is proposed
 */
export function proposeOutsideFindings({ projectDir, card, issues = [] }) {
  const outside = issues.filter((issue) => issue?.contract === "outside");
  if (outside.length === 0) return null;
  const cardId = notebookIdOf(card);
  try {
    const { proposed, lockLeft } = appendProposedItems({ projectDir, cardId, items: outside.map(proposalOf) }); // formatted here: a malformed finding loses the proposals, never the verdict
    const done = `${proposed.length} finding(s) proposed as contract items in the notebook of ${cardId}`;
    if (lockLeft) return `⚠ notebook: ${done}, but kj cannot free its lock: ${lockLeft}`; // as kj notebook says it
    return proposed.length === 0 ? null : `ℹ notebook: ${done}; kj notebook --card ${cardId} lets the panel agree them`;
  } catch (err) {
    const why = err.code === "ECARDHELD" ? `kj notebook holds the card (lock ${err.lock}); review again once it ends to propose them` : err.message;
    return `⚠ notebook: the ${outside.length} finding(s) outside the contract were not saved to the notebook of ${cardId}: ${why}`;
  }
}
