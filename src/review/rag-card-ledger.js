/**
 * HU-6054 — the RAG queries of a card last as long as the card. The lane's
 * Sentinel state keeps only its most recent sessions, so a card worked over
 * several rounds of `kj code` would lose its first coder's queries. Once kj code
 * or kj test takes a card (or its review runs) it is the lane's active card, from
 * then on. Right after each agent's run and at the review, the queries the lane's
 * sessions asked since then, with their own hits, are kept for that card alone in
 * `.karajan/harness/rag-cards/<HU>.json`; the review joins them. So a lane reused
 * for a new card never hands it what the previous one asked. Queries go by time, not
 * by session: the session that orchestrates works one card after another, and two cards
 * never run at once in a lane, which has one working tree and one branch. A closed card's
 * file is removed when the next card is taken. The Sentinel hooks are untouched.
 * HU-6107: a CLI query names the branch it was asked on, and a card the branch it starts on: a CLI
 * query that names one is the card's only on that branch, even asked before the card started.
 * HU-6215: the main checkout keeps a card's queries too, by branch: there the card's are the CLI queries asked on
 * the branch that bounds them (mainCheckoutBranch: never the base nor a detached HEAD, which keep none), kept in its
 * file past the CLI ledger's last queries and read for that branch alone. The main tree's hook sessions name no branch and stay out.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveSentinelRoot } from "../harden/sentinel-hooks.js";
import { readBoardConfig } from "../hu/board-config.js";
import { boardKey } from "../hu/board-key.js";
import { readCache } from "../hu/team-board-cache.js";
import { listPlans, loadPlan } from "../plan/plan-store.js";
import { checkedOutBranch } from "../utils/checked-out-branch.js";
import { isLane } from "../utils/is-lane.js";
import { cliQueriesOn, forgetCliQueriesBefore, forgetCliQueriesOffBranch, mainCheckoutBranch, readRagState } from "./rag-cli-ledger.js";

export { isLane };

const CARD_ID = /^[\w-]+$/;
const CLOSED = new Set(["done", "failed", "skipped"]);
const harnessDir = (root) => path.join(root, ".karajan", "harness");
const cardsDir = (root) => path.join(harnessDir(root), "rag-cards");
const cardFile = (root, cardId) => path.join(cardsDir(root), `${cardId}.json`);
// Next to rag-cards/, never inside it: no card's file can be it, and forgetClosedCards never lists it.
const activeFile = (root) => path.join(harnessDir(root), "rag-active-card.json");
const listOf = (value) => (Array.isArray(value) ? value : []);
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const asSession = (queries) => ({ rag_queries: queries, rag_hits: queries.flatMap((q) => listOf(q?.hits)) });

/** Written whole and atomically, so a reader never sees half a file. */
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

/** Joins the queries (sorted by `ts`, one per `ts` and `text`) and the deduplicated hits of every session. */
export function joinSessions(list) {
  const seen = new Set();
  const queries = list.flatMap((s) => listOf(s?.rag_queries)).filter((q) => {
    const key = JSON.stringify([q?.ts ?? null, q?.text ?? null]);
    return seen.has(key) ? false : seen.add(key);
  });
  queries.sort((a, b) => (a?.ts || 0) - (b?.ts || 0));
  const hits = [...new Set(list.flatMap((s) => listOf(s?.rag_hits)))];
  return { queries, hits };
}

/**
 * The root of a checkout where `cardId` may name a file, or null (a path-like id, or a checkout with no Sentinel
 * harness: none is created here, so the review still tells a tree without one apart).
 */
function harnessRootFor(projectDir, cardId) {
  if (!CARD_ID.test(String(cardId ?? ""))) return null;
  const root = resolveSentinelRoot(projectDir);
  return existsSync(harnessDir(root)) ? root : null;
}

/** harnessRootFor, for a lane only: the main tree has no active card. */
function laneRootFor(projectDir, cardId) {
  const root = harnessRootFor(projectDir, cardId);
  return root && isLane(root) ? root : null;
}

/** HU-6215: in the main checkout, the CLI queries asked on `branch`, the one mainCheckoutBranch names: none without it. */
const mainBranchSession = (root, branch) => asSession(cliQueriesOn(root, branch));

/** HU-6215: of the queries kept for a card, the ones asked on `branch`, with their own hits: none without a branch. */
const keptOnBranch = (queries, branch) => asSession(listOf(queries).filter((q) => branch && q?.branch === branch));

/**
 * What is kept for the card (`{queries, hits}`), or null when nothing is: no harness, no query. HU-6215: in the main
 * checkout, only what was asked on the branch that bounds them (mainCheckoutBranch, the base read from `config`), kept
 * for it or still in the CLI ledger.
 */
export function readCardQueries(projectDir, cardId, { config = null } = {}) {
  const root = harnessRootFor(projectDir, cardId);
  if (!root) return null;
  const kept = readJson(cardFile(root, cardId));
  if (isLane(root)) {
    const joined = joinSessions([{ rag_queries: kept?.queries, rag_hits: kept?.hits }]);
    return joined.queries.length ? joined : null;
  }
  // Read once, so the kept queries and the live ones are of the same branch.
  const branch = mainCheckoutBranch(root, config);
  const joined = joinSessions([keptOnBranch(kept?.queries, branch), mainBranchSession(root, branch)]);
  return joined.queries.length ? joined : null;
}

/** The lane's active card and since when (`{card, since}`), or null when none is recorded or its file is broken. */
function readActiveCard(root) {
  const active = readJson(activeFile(root));
  return typeof active?.card === "string" && Number.isFinite(active?.since) ? active : null;
}

/**
 * The card is the lane's active one from `now` on, on the branch checked out: what isCardQuery says is its own is kept
 * for it. The active card taken again keeps its start, so its earlier rounds still count, and one recorded with no
 * branch takes the one checked out (namedBranch). With no card before it, the CLI queries asked before on another
 * branch go (HU-6107): of what the lane asked before it, the card takes only its branch's. Null where laneRootFor
 * finds no lane to write in.
 */
export function startCardQueries(projectDir, cardId, { now = Date.now() } = {}) {
  const root = laneRootFor(projectDir, cardId);
  if (!root) return null;
  const active = readActiveCard(root);
  if (active?.card === cardId) return active.branch ? active : namedBranch(root, active);
  const branch = checkedOutBranch(root);
  if (active) handOver(root, active, { now, branch });
  else forgetCliQueriesOffBranch(root, now, branch);
  const started = { card: cardId, since: now, ...(branch ? { branch } : {}) };
  writeJson(activeFile(root), started);
  return started;
}

/**
 * HU-6107: the active card recorded with no branch (by a kj from before HU-6107, or taken on a detached HEAD) and taken
 * again names the branch checked out, its start kept: from then on the CLI queries asked on it are its own.
 */
function namedBranch(root, active) {
  const branch = checkedOutBranch(root);
  if (!branch) return active;
  const named = { ...active, branch };
  writeJson(activeFile(root), named);
  return named;
}

/**
 * The outgoing card keeps what it asked until `now` (its end is the new one's start: no query is of both) and its CLI
 * queries go, so they never reach the new card's live ledger. HU-6107: the ones asked on the new card's branch, when
 * the outgoing card did not start on it, are the new card's and stay.
 */
function handOver(root, active, { now, branch }) {
  keepCardQueries(root, active.card, { until: now });
  forgetCliQueriesBefore(root, now, { exceptBranch: branch === active.branch ? null : branch });
}

/**
 * Asked for the active card before `until`. HU-6107: a CLI query that names its branch is the card's only when the card
 * started on that branch, whenever it was asked; one that names none (a hook's, or asked on a detached HEAD), once it started.
 */
function isCardQuery(q, active, until) {
  if (!(q?.ts < until)) return false;
  return q.branch ? q.branch === active.branch : q.ts >= active.since;
}

/** What the lane's sessions asked for `cardId`, its active card (isCardQuery), as one session holding those queries' own hits. */
function askedSinceStart(root, cardId, until) {
  const active = readActiveCard(root);
  if (active?.card !== cardId) return { rag_queries: [], rag_hits: [] };
  const sessions = Object.values(readRagState(root)?.sessions ?? {});
  const asked = sessions.flatMap((s) => listOf(s?.rag_queries)).filter((q) => isCardQuery(q, active, until));
  return { rag_queries: asked, rag_hits: asked.flatMap((q) => listOf(q?.hits)) };
}

/**
 * Keeps, for the lane's active card only, what was asked for it (isCardQuery, before `until`), joined with what was kept
 * for it. HU-6215: in the main checkout, what was asked on the branch mainCheckoutBranch names, every branch's kept so far
 * staying in its file; what it returns there is that branch's alone, with their hits, and nothing without one.
 */
export function keepCardQueries(projectDir, cardId, { until = Infinity, config = null } = {}) {
  const root = harnessRootFor(projectDir, cardId);
  if (!root) return null;
  const lane = isLane(root);
  // Read once, so what is kept and what is returned are of the same branch.
  const branch = lane ? null : mainCheckoutBranch(root, config);
  const kept = readJson(cardFile(root, cardId));
  const asked = lane ? askedSinceStart(root, cardId, until) : mainBranchSession(root, branch);
  const joined = joinSessions([{ rag_queries: kept?.queries, rag_hits: kept?.hits }, asked]);
  if (asked.rag_queries.length) writeJson(cardFile(root, cardId), { card: cardId, ...joined });
  return lane ? joined : joinSessions([keptOnBranch(joined.queries, branch)]);
}

/** Removes what was kept for every card `statusOf` says is closed (done, failed, skipped); an unknown card stays. */
export function forgetClosedCards(projectDir, { statusOf }) {
  const root = resolveSentinelRoot(projectDir);
  let names;
  try { names = readdirSync(cardsDir(root)); } catch { return []; }
  const ids = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).filter((id) => CARD_ID.test(id));
  const closed = ids.filter((id) => CLOSED.has(statusOf(id)));
  for (const id of closed) rmSync(cardFile(root, id), { force: true });
  return closed;
}

/** kj code and kj test, right after the agent's run: keeping never fails the command, a failure is a warning. */
export function keepCardQueriesOrWarn(projectDir, cardId, logger, config = null) {
  try { keepCardQueries(projectDir, cardId, { config }); }
  catch (err) { logger.warn(`rag: the queries of ${cardId} were not kept for its review (${err.message})`); }
}

/** kj code and kj test once the card is taken, its review before it keeps: never failing the command either. */
export function startCardQueriesOrWarn(projectDir, cardId, logger) {
  try { startCardQueries(projectDir, cardId); }
  catch (err) { logger.warn(`rag: ${cardId} is not the lane's card, what it asks is not kept for its review (${err.message})`); }
}

/** The cards this machine knows without any network call: the shared board's local copy, or the plans of a local board. */
async function knownCards(projectDir) {
  const board = await readBoardConfig(projectDir);
  if (board.backend !== "local") return readCache(projectDir, boardKey(board).cacheFile).hus ?? [];
  const plans = await Promise.all((await listPlans(projectDir)).map((p) => loadPlan(projectDir, p.planId)));
  return plans.flatMap((p) => p?.hus ?? []);
}

/** Once a card is taken: what was kept for the cards known to be closed goes; no network call. */
export async function forgetCardsClosedOnBoard(projectDir, logger) {
  try {
    const cards = await knownCards(projectDir);
    const statuses = new Map(cards.flatMap((c) => [c?.id, c?.short_id].filter(Boolean).map((id) => [String(id).toUpperCase(), c.status ?? null])));
    return forgetClosedCards(projectDir, { statusOf: (id) => statuses.get(id.toUpperCase()) ?? null });
  } catch (err) {
    logger.warn(`rag: the queries kept for closed cards were not removed (${err.message})`);
    return [];
  }
}
