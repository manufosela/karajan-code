// HU-6236: `kj hu move <id> done --already-met <reason>` closes a card whose tests passed on the code from the start (its tester
// contract holds greenFromStart). What can fail in taking its contract away is read and checked first; then the board takes the close,
// with its reason; only then it is read again and the contract goes: the tester's files that kept their recorded hash, whose index entry
// is HEAD's or those bytes, leave the index, move to .karajan/harness/refused-tests/<id> (where kj test keeps what it
// refuses, an earlier copy gone) and go back to HEAD's version, or leave the tree when HEAD has none; the tests it retired, still absent,
// whose index entry is HEAD's or their deletion, come back as HEAD has them, in the tree and then in the index; any other stays as it is,
// named. The close, with its reason, is one more of the card's events: a board that keeps no reason does not lose it. With --json, stdout
// holds the move's document alone: the notices go to stderr.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { indexState, uncommitted } from "../harden/pending-seal.js";
import { contractDrift, contractFile, readContract } from "../test/contract.js";
import { prepareTakeAway, REFUSED_EXT } from "../test/refused-run.js";
import { isOffline } from "./board-errors.js";
import { appendCardEvent } from "./card-events.js";
import { cardState } from "./card-flow.js";
import { gateBase, nextOf } from "./step-gate.js";

/** The card's contract when it is recorded as green from the start; any other card is refused, naming its next command. */
async function assertAlreadyMet({ projectDir, config, cardId, status, reason }) {
  if (status !== "done") throw new Error(`--already-met closes a card: it goes with the status done, not ${status}`);
  if (!reason) throw new Error(`${cardId}: --already-met needs a reason saying why the code already meets the card's criteria`);
  const contract = readContract(projectDir, cardId);
  if (contract?.greenFromStart === true) return contract;
  const { ref, name } = gateBase({ projectDir, base: null, config });
  if (!ref) throw new Error(`${cardId}: cannot tell whether it is already met, base branch ${name} not found: set base_branch in the kj config`);
  const lines = await nextOf(projectDir, cardId, await cardState({ projectDir, cardId, base: ref }), { pr: null, base: ref, warning: null });
  throw new Error([`${cardId}: it is not recorded as green from the start, so it cannot be closed as already met`, ...lines].join("\n"));
}

/** What taking the contract away needs, read and checked before the board takes the close and read again once it took it: the files at
 * their recorded hash whose index entry loses nothing on leaving it (moving), with HEAD's version of each and the folder they move to, the
 * retired tests still absent whose index entry is HEAD's or their deletion (restoring), and the others (changed), which stay as they are on
 * disk and in the index. */
function takeAwayPlan(projectDir, cardId, contract) {
  const drifted = new Set(contractDrift(projectDir, contract)); // a retired test back on disk is one
  const recorded = new Map(contract.files.map(({ path, sha256 }) => [String(path), sha256]));
  const paths = [...new Set([...recorded.keys(), ...(contract.retired ?? []).map(String)])];
  const unchanged = paths.filter((path) => !drifted.has(path));
  const staged = unchanged.length ? uncommitted(projectDir, unchanged) : new Map();
  // Its index entry is HEAD's (none, for a new file) or what the tester left: the recorded bytes, which the copy keeps, or the deletion of a
  // test it retired. Any other, a staged deletion of a test it wrote too, stays.
  const leaves = (path) => !staged.get(path) || (recorded.has(path) ? indexState(projectDir, path)?.sha256 === recorded.get(path) : indexHoldsNothing(projectDir, path));
  const leaving = unchanged.filter(leaves);
  const [moving, restoring] = [leaving.filter((path) => recorded.has(path)), leaving.filter((path) => !recorded.has(path))];
  const changed = paths.filter((path) => !leaving.includes(path));
  return { moving, changed, ...prepareTakeAway(projectDir, cardId, moving, restoring) };
}

/** Whether the index holds nothing at the path nor under it: the deletion of a test the card retired, as kj stages it. */
function indexHoldsNothing(projectDir, path) {
  return execFileSync("git", ["--literal-pathspecs", "ls-files", "-z", "--", path], { cwd: projectDir, stdio: "pipe" }).length === 0;
}

/** Takes the contract away: its files at their recorded hash leave the index first, then move to the folder and go back to HEAD's version,
 * or leave the tree; the tests it retired come back as HEAD has them, on disk first, then in the index; the others stay and are named, as
 * those kj cannot move safely are. With --json the notice goes to stderr (HU-5628): stdout holds the move's document alone. */
function takeContractAway({ projectDir, cardId, plan, say, json }) {
  unstage(projectDir, plan.moving);
  const { taken, back, left } = plan.run();
  unstage(projectDir, back);
  fs.rmSync(contractFile(projectDir, cardId));
  const moved = taken.length ? `; the tester's tests moved to ${plan.folder}: ${taken.map((p) => `${p}${REFUSED_EXT}`).join(", ")} (each file kept with the ${REFUSED_EXT} extension)` : "";
  const restored = back.length ? `; the tests it retired are back as HEAD has them: ${back.join(", ")}` : "";
  say[json ? "error" : "log"](`${cardId}: the contract is taken away${moved}${restored}`);
  if (plan.changed.length) say.warn(`⚠ ${cardId}: left where they are, as they changed since the tester recorded them, on disk or in the index: ${plan.changed.join(", ")}`);
  if (left.length) say.warn(`⚠ ${cardId}: left where they are, as kj cannot move them safely: ${left.join(", ")}`);
}

/** The paths leave the index (HEAD's version, if any, is what it keeps): staged, they would wait there to be committed. */
function unstage(projectDir, paths) {
  if (paths.length) execFileSync("git", ["--literal-pathspecs", "reset", "-q", "--", ...paths], { cwd: projectDir, stdio: "pipe" });
}

/** The close on its board, as `run(flags)` returns it; an offline shared board refuses it, as a close is never queued without its reason. */
async function closeOnBoard({ cardId, run, flags }) {
  try {
    return await run(flags);
  } catch (err) {
    if (!isOffline(err)) throw err;
    throw new Error(`${cardId} is not closed: the shared board did not answer, and a close is never queued without its reason: run it again once the board answers (${err.message})`, { cause: err });
  }
}

/** The close as the card's event: its reason with it, and a stop done, so whoever follows the card never takes it for a step that failed. */
const recordClose = (projectDir, cardId, reason) =>
  appendCardEvent(projectDir, cardId, { command: `kj hu move ${cardId} done --already-met`, outcome: "closed as already met", next: null, stop: "done", reason });

/** Returns what the move returns; a board that fails, or is offline, leaves the files, the contract and the card's events as they are. */
export async function alreadyMetMove({ config, projectDir, args, flags, run, say }) {
  const [cardId, status] = args;
  const { alreadyMet, ...rest } = flags;
  const reason = typeof alreadyMet === "string" ? alreadyMet.trim() : "";
  const contract = await assertAlreadyMet({ projectDir, config, cardId, status, reason });
  takeAwayPlan(projectDir, cardId, contract); // what can fail there fails before the board takes the close
  const moved = await closeOnBoard({ cardId, run, flags: { ...rest, doneReason: reason, noQueue: true } });
  recordClose(projectDir, cardId, reason);
  // Read again once the board took the close, and only this one acted on: a path that changed meanwhile stays, and is named.
  takeContractAway({ projectDir, cardId, plan: takeAwayPlan(projectDir, cardId, contract), say, json: Boolean(flags.json) });
  return moved;
}
