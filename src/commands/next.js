/**
 * HU-5829: `kj next --card <id>`: the card's state and the one command that comes next. It reads what kj recorded
 * (card-flow.js) and the PR of the branch (gh pr view) and starts no agent; it writes only a merged card's boards (HU-5834).
 */
import { baseBranchFrom } from "../config/base-branch.js";
import { cardBranch } from "../hu/card-branch.js";
import { cardState } from "../hu/card-flow.js";
import { splitWaiting } from "../hu/card-split.js";
import { syncMerged } from "../hu/board-sync.js";
import { readContract } from "../test/contract.js";
import { unstagedPaths } from "../usage/tree-lines.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { repoPrefix, unsealedNotice, withoutPendingSeal } from "../harden/pending-seal.js";
import { unstagedTracked, unstagedTrackedNote } from "../git/pr-branch.js";
import { alreadyMetOf, describeNext, formatNext, nextJson, readPrState, testerContract, userTurn } from "../hu/next-command.js";

/** The refusal as kj next prints it: the text, or --json with state, step and command null and foreign_branch holding the branch, its owner and the way on. */
function refuseForeign({ foreign, flags, log }) {
  const { branch, owner, wayOn, reason } = foreign;
  const next = { card: flags.card, state: null, step: null, command: null, foreignBranch: foreign };
  log(flags.json
    ? JSON.stringify({ card: flags.card, state: null, next: null, command: null, foreign_branch: { branch, owner, way_on: wayOn } })
    : `${flags.card}: ${reason}`);
  return next;
}

/** The card's statement and criteria, or null when kj cannot read them (an external card, or one the board lacks). */
async function cardTextOf(projectDir, cardId) {
  const card = await resolveCardContext({ projectDir, ref: cardId }).catch(() => null);
  if (!card || card.external) return null;
  return [card.section, ...[...(card.acceptanceTests ?? []), ...(card.tests ?? [])].map((t) => t.content)].join("\n");
}

/** HU-6430: the tracked files kj pr would refuse that the step does not name already (`outside`); asked from the review on. */
async function uncommittedFor(projectDir, step, outside) {
  if (!["review", "commit", "pr"].includes(step)) return [];
  const prefix = repoPrefix(projectDir);
  const named = new Set(outside.map((file) => `${prefix}${file}`));
  return (await unstagedTracked(projectDir)).filter((file) => !named.has(file));
}

/** `runGh` runs gh with the given args and resolves its stdout; left out, the real gh in projectDir. */
export async function nextCommand({ config, flags = {}, log = console.log, runGh } = {}) {
  const projectDir = config?.projectDir || process.cwd();
  // HU-6251: another card's branch or the base branch has no state of this card: the refusal comes in its place, and nothing is read or written.
  const foreign = await cardBranch({ projectDir, cardId: flags.card, config: config ?? {}, base: flags.base });
  if (foreign) return refuseForeign({ foreign, flags, log });
  const base = flags.base || baseBranchFrom({ config, projectDir });
  // A warning from the lookup means the PR is unknown: the steps that rest on it get no command.
  const { pr, warning } = await readPrState(projectDir, runGh);
  const state = await cardState({ projectDir, cardId: flags.card, base, pr });
  const { user, pendingHandoffs } = await userTurn(projectDir, { readCardText: () => cardTextOf(projectDir, flags.card) });
  // Only a tests_written card is retried on its tester contract: what the retry needs is read for it alone.
  const tester = state === "tests_written" ? await testerContract(projectDir, flags.card) : null;
  const outside = state === "code_written" ? withoutPendingSeal(projectDir, unstagedPaths(projectDir)) : []; // HU-6213
  const alreadyMet = alreadyMetOf(projectDir, flags.card, state); // HU-6236
  const redUnverified = state === "red_again" && readContract(projectDir, flags.card)?.red === "unverified"; // HU-6262
  const waiting = await splitWaiting(projectDir, state, outside, flags.card); // HU-6282
  const described = describeNext(state, flags.card, { pr, user, prUnknown: warning !== null, base, tester, outside, waiting, alreadyMet, redUnverified });
  // HU-5834: a merged card is done on its boards with its commits and PR; what a board did not take is one more warning.
  const warnings = [warning, ...(state === "merged" ? await syncMerged({ projectDir, cardId: flags.card, base, pr, config, runGh }) : [])].filter(Boolean);
  const next = { card: flags.card, ...described, pendingHandoffs, warning: warnings.length ? warnings.join("; ") : null };
  // HU-6213: an installation not sealed yet is said once: a field of the JSON, a line of the text.
  const unsealed = unsealedNotice(projectDir);
  const uncommitted = await uncommittedFor(projectDir, next.step, outside);
  log(flags.json ? JSON.stringify({ ...nextJson(next), alternative: next.alternative ?? null, waiting: next.waiting ?? null, foreign_branch: null, unsealed, ...(uncommitted.length && { uncommitted }) }) /* HU-6236, HU-6251, HU-6282 */ : [formatNext(next), unsealed, unstagedTrackedNote(uncommitted)].filter(Boolean).join("\n"));
  return next;
}
