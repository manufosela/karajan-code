/**
 * HU-5829: `kj next --card <id>`: the card's state and the one command that comes next. It reads what kj recorded
 * (card-flow.js) and the PR of the branch (gh pr view) and starts no agent; it writes only a merged card's boards (HU-5834).
 */
import { baseBranchFrom } from "../config/base-branch.js";
import { cardState } from "../hu/card-flow.js";
import { syncMerged } from "../hu/board-sync.js";
import { unstagedPaths } from "../usage/tree-lines.js";
import { describeNext, formatNext, nextJson, readPrState, testerContract, userTurn } from "../hu/next-command.js";
import { EXCEPTED_STEPS } from "../hu/step-gate.js";

/** `runGh` runs gh with the given args and resolves its stdout; left out, the real gh in projectDir. */
/** `blocked` ({step?, why}, HU-5833): a case the card's table does not cover stops it; the user's kj step-except comes next, for a step whose command reads one. */
export async function nextCommand({ config, flags = {}, log = console.log, runGh, blocked = flags.blockedWhy ? { step: flags.blockedStep ?? null, why: flags.blockedWhy } : null } = {}) {
  if (blocked && ![null, undefined, ...EXCEPTED_STEPS].includes(blocked.step)) throw new Error(`kj next: no command reads an exception for the step "${blocked.step}", only for ${EXCEPTED_STEPS.join(", ")}`);
  const projectDir = config?.projectDir || process.cwd();
  const base = flags.base || baseBranchFrom({ config, projectDir });
  // A warning from the lookup means the PR is unknown: the steps that rest on it get no command.
  const { pr, warning } = await readPrState(projectDir, runGh);
  const state = await cardState({ projectDir, cardId: flags.card, base, pr });
  const { user, pendingHandoffs } = await userTurn(projectDir);
  // Only a tests_written card is retried on its tester contract: what the retry needs is read for it alone.
  const tester = state === "tests_written" ? await testerContract(projectDir, flags.card) : null;
  const outside = state === "code_written" ? unstagedPaths(projectDir) : [];
  // The proposed kj step-except carries an explicit --base: it then reads the card against the branch read here.
  const except = blocked && { ...blocked, base: flags.base };
  const described = describeNext(state, flags.card, { pr, user, prUnknown: warning !== null, base, tester, outside, blocked: except });
  // HU-5834: a merged card is done on its boards with its commits and PR; what a board did not take is one more warning.
  const warnings = [warning, ...(state === "merged" ? await syncMerged({ projectDir, cardId: flags.card, base, pr, config, runGh }) : [])].filter(Boolean);
  const next = { card: flags.card, ...described, pendingHandoffs, warning: warnings.length ? warnings.join("; ") : null };
  log(flags.json ? JSON.stringify(nextJson(next)) : formatNext(next));
  return next;
}
