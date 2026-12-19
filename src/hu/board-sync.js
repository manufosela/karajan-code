// HU-5834 (ADR 0087): each transition of the card's table moves the card on the boards the project uses (its configured
// board, the Planning Game when chosen, the HU Board only when there is no other); what fails is a warning naming the board.
import { execFileSync } from "node:child_process";
import { listPlans, loadPlan, savePlan } from "../plan/plan-store.js";
import { BOARD_FILE, readBoardConfig } from "./board-config.js";
import { CARD_STATES, cardState } from "./card-flow.js";
import { loadManager } from "./managers/index.js";
import { ghRun } from "./next-command.js";
import { gateBase } from "./step-gate.js";

const git = (projectDir, args) => execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const refExists = (projectDir, ref) => { try { git(projectDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); return true; } catch { return false; } };

/** The base the step gate counts from (gateBase) as a commit here, else its remote-tracking ref: a clone without the branch. */
function commitBase({ projectDir, base, config = null }) {
  const { ref, name } = gateBase({ projectDir, base, config });
  if (ref) return ref;
  if (refExists(projectDir, `origin/${name}`)) return `origin/${name}`;
  throw new Error(`base branch ${name} not found`);
}

// The two ends of the table; every state between them is the card in progress.
const END_STATUS = new Map([["new", "pending"], ["merged", "done"]]);

/** The board status each state of the card's table stands for. */
export const BOARD_STATUS_FOR_STATE = Object.freeze(Object.fromEntries(CARD_STATES.map((state) => [state, END_STATUS.get(state) ?? "running"])));

export function boardStatusFor(state) {
  if (!Object.hasOwn(BOARD_STATUS_FOR_STATE, state)) throw new Error(`unknown card state: ${state}`);
  return BOARD_STATUS_FOR_STATE[state];
}

const NAMES = Object.freeze({ github: "GitHub", linear: "Linear", "planning-game": "Planning Game", "hu-board": "the HU Board" });
const nameOf = ({ kind }) => NAMES[kind] ?? kind;
const planningGameChosen = (config) => config?.state_backend === "planning-game" || config?.planning_game?.enabled === true;
const reason = (err) => (err.stderr?.trim() ? err.stderr : err.message).trim().split("\n")[0]; // a command's own words first

/**
 * What the boards record of the card: its state and, once merged, its PR and its commits, the PR's own when kj read them,
 * else those beyond base, which a base that already holds them leaves empty; `gaps`, what kj could not read.
 */
function recordOf({ projectDir, config, state, base, pr = null, commits = null }) {
  if (state !== "merged") return { meta: { state }, gaps: [] };
  if (commits?.length) return { meta: { state, pr, commits }, gaps: [] };
  try {
    const range = `${commitBase({ projectDir, base, config })}..HEAD`;
    const out = git(projectDir, ["log", "--format=%H%x1f%s%x1f%aI%x1f%an", range]);
    const found = out.split("\n").filter(Boolean).map((line) => Object.fromEntries(["hash", "message", "date", "author"].map((k, i) => [k, line.split("\x1f")[i]])));
    return found.length ? { meta: { state, pr, commits: found }, gaps: [] } : { meta: { state, pr }, gaps: [`its commits (kj found none in ${range})`] };
  } catch (err) {
    return { meta: { state, pr }, gaps: [`its commits (${reason(err)})`] };
  }
}

/** What a board misses of a merged card: all of it on a manager that takes only the status, else what kj could not read. */
function missedOn(board, meta, gaps) {
  if (meta.state !== "merged") return [];
  return board.statusOnly ? ["its commits and PR (its manager takes only the status)"] : gaps;
}

async function moveOnHuBoard(projectDir, id, status, meta) {
  for (const { planId } of await listPlans(projectDir)) {
    const plan = await loadPlan(projectDir, planId);
    const hu = (plan.hus ?? []).find((h) => h.short_id === id || h.id === id);
    if (!hu) continue;
    Object.assign(hu, { status, card_state: meta.state }, meta.pr && { pr: meta.pr }, meta.commits && { commits: meta.commits });
    await savePlan(projectDir, plan);
    return true;
  }
  return false;
}

/** The Planning Game moves through its manager, which kj does not have yet (KJC-TSK-1417, ADR 0029): until then, by hand. */
const planningGameBoard = (manager) => (manager ? { kind: "planning-game", move: (...args) => manager.move(...args) } : { kind: "planning-game", byHand: true });

/** The boards a transition moves: the configured one, Planning Game when chosen, the HU Board only when none of them. */
export async function resolveActiveBoards({ projectDir, config = {}, deps = {} }) {
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  const active = [];
  if (board.backend !== "local") {
    // statusOnly: a manager of the story contract takes move(id, status), a merged card's commits and PR do not reach it.
    active.push({ kind: board.backend, statusOnly: true, move: async (...args) => (await (deps.loadManager ?? loadManager)(board, { projectDir })).move(...args) });
  }
  if (planningGameChosen(config)) active.push(planningGameBoard(deps.planningGame));
  return active.length ? active : [{ kind: "hu-board", move: (id, status, meta) => moveOnHuBoard(projectDir, id, status, meta) }];
}

/** Moves the card on each board: a board that fails, or what it misses of a merged card, is a warning naming it. */
async function moveOnBoards(boards, { cardId, status, meta, gaps, logger, warn }) {
  for (const board of boards) {
    if (board.byHand) { warn(`${nameOf(board)}: kj has no manager for it yet (KJC-TSK-1417); move ${cardId} there by hand`); continue; }
    try {
      // The HU Board answers false for a card it does not hold: the step that took the card already refused unknown ones.
      if ((await board.move(cardId, status, meta)) === false) logger.info?.(`${cardId} is not on the HU Board: nothing to move`);
      for (const missed of missedOn(board, meta, gaps)) warn(`${nameOf(board)} has ${cardId} ${status} without ${missed}`);
    } catch (err) {
      warn(`${nameOf(board)} did not move ${cardId} to ${status}: ${reason(err)}`);
    }
  }
}

/**
 * Moves the card to its state's status on every active board, a merged one with its commits and PR where the board keeps
 * them. `read` gives the card ({ state, base, pr, commits }) when the caller has not read it; `gaps`, what the caller could not
 * read. Nothing fails the step: a board, its board.yml or a card kj cannot read is a warning naming the board.
 */
export async function syncCardBoard({ projectDir, cardId, state, base, pr = null, commits = null, config = {}, logger, deps = {}, gaps = [], read = () => ({ state, base, pr, commits }) }) {
  const warnings = [];
  const warn = (text) => { warnings.push(text); logger.warn(text); };
  let names = `the board of ${BOARD_FILE}`; // all kj can name before it reads board.yml
  let boards;
  let card;
  try {
    boards = await resolveActiveBoards({ projectDir, config, deps });
    names = boards.map(nameOf).join(" and ");
    card = await read();
  } catch (err) {
    warn(`${names} did not move ${cardId}: ${reason(err)}`);
    return { status: null, warnings, blocked: false };
  }
  const status = boardStatusFor(card.state);
  const { meta, gaps: unread } = recordOf({ projectDir, config, ...card });
  await moveOnBoards(boards, { cardId, status, meta, gaps: [...gaps, ...unread], logger, warn });
  return { status, warnings, blocked: false };
}

// GitHub cuts a long headline with "…" and carries the rest at the start of the body: the subject is both halves.
const subjectOf = ({ messageHeadline: head = "", messageBody: body = "" }) => (head.endsWith("…") && body.startsWith("…") ? head.slice(0, -1) + body.slice(1).split("\n")[0] : head);

/** The merged PR as gh gives it: its url, when it merged and its own commits, which hold even once the base pulled them. */
async function readMergedPr({ projectDir, pr, runGh }) {
  const view = JSON.parse(await (runGh ?? ghRun(projectDir))(["pr", "view", String(pr.number), "--json", "url,mergedAt,commits"]));
  if (!view.url) throw new Error("gh pr view gave no url");
  const commits = (view.commits ?? []).map((c) => ({ hash: c.oid, message: subjectOf(c), date: c.authoredDate, author: c.authors?.[0]?.name }));
  return { pr: { ...pr, url: view.url, mergedAt: view.mergedAt }, commits };
}

/** kj next found the card's PR merged: the card is done with its commits and PR, whoever merged it. Returns the warnings. */
export async function syncMerged({ projectDir, cardId, base, pr, config, runGh }) {
  const gaps = [];
  let merged = { pr, commits: null };
  try {
    merged = await readMergedPr({ projectDir, pr, runGh });
    if (!merged.commits.length) gaps.push("the commits of its PR (gh pr view gave none)");
  } catch (err) {
    gaps.push(`the url and commits of its PR (${reason(err)})`);
  }
  return (await syncCardBoard({ projectDir, cardId, state: "merged", base, ...merged, config, logger: { warn: () => {} }, gaps })).warnings;
}

/** After a step: the card's state on the base the step gate counts from, read from the config as loaded (its explicit base kept). */
export async function syncStep({ config = null, projectDir = config?.projectDir ?? process.cwd(), logger, cardId, base }) {
  const read = async () => {
    const at = commitBase({ projectDir, base, config });
    return { state: await cardState({ projectDir, cardId, base: at }), base: at };
  };
  return syncCardBoard({ projectDir, cardId, config, logger, read });
}
