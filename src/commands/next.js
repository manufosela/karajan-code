/**
 * HU-5829: `kj next --card <id>`: the card's state and the one command that comes next. It only reads what kj
 * recorded (card-flow.js) and the PR of the branch (gh pr view): it starts no agent and changes nothing.
 */
import { baseBranchFrom } from "../config/base-branch.js";
import { cardState } from "../hu/card-flow.js";
import { describeNext, formatNext, nextJson, readPrState, userTurn } from "../hu/next-command.js";

/** `runGh` runs gh with the given args and resolves its stdout; left out, the real gh in projectDir. */
export async function nextCommand({ config, flags = {}, log = console.log, runGh } = {}) {
  const projectDir = config?.projectDir || process.cwd();
  const base = flags.base || baseBranchFrom({ config, projectDir });
  // A warning from the lookup means the PR is unknown: the steps that rest on it get no command.
  const { pr, warning } = await readPrState(projectDir, runGh);
  const state = await cardState({ projectDir, cardId: flags.card, base, pr });
  const { user, pendingHandoffs } = await userTurn(projectDir);
  const next = { card: flags.card, ...describeNext(state, flags.card, { pr, user, prUnknown: warning !== null }), pendingHandoffs, warning };
  log(flags.json ? JSON.stringify(nextJson(next)) : formatNext(next));
  return next;
}
