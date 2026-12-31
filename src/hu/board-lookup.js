/**
 * KJC-BUG-0454: one card of the HU Board, read where `kj hu` keeps it. `kj code --card`
 * looked in the old kj run store, so every card `kj hu add` created was "not found".
 * Shared board: the GitHub issue HU-<n>, as `kj hu list` reads it. Local board: the
 * plan backlog, by id or short id.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { listPlans, loadPlan, plansDir } from "../plan/plan-store.js";
import { readBoardConfig } from "./board-config.js";
import { loadManager } from "./managers/index.js";
import { pinGhIdentity } from "./gh-identity.js";
import { listWithCache } from "./team-board-cache.js";
import { boardKey } from "./board-key.js";

/** HU-6014: ids the HU Board mints (HU-<n>); any other ref is a card of an external board (resolveCardContext). */
export const HU_BOARD_ID = /^HU-/i;

/** HU-6014: the card in the plan backlog (the local board and the shared boards' mirrors), by id or short id; null when none holds it. */
export async function planHu(projectDir, ref, deps = {}) {
  for (const meta of await (deps.listPlans ?? listPlans)(projectDir)) {
    const plan = await (deps.loadPlan ?? loadPlan)(projectDir, meta.planId);
    const hu = (plan.hus || []).find((h) => h.id === ref || h.short_id === ref);
    if (hu) return hu;
  }
  return null;
}

export const REF_SEPARATOR = " · "; // external_ref joins a tracker card and an issue (src/commands/hu.js)
const refsOf = (ref) => String(ref ?? "").split(REF_SEPARATOR).filter(Boolean);

/**
 * A plan's HU as `{id, name, refs, status}`. `id` is the canonical one; `name` is the short id the
 * user sees and branches carry (HU-0001), so it is also a ref when it is not the id.
 */
const planCard = (h) => {
  const name = h.short_id || h.id;
  const refs = refsOf(h.external_ref);
  return { id: h.id, name, refs: name === h.id ? refs : [name, ...refs], status: h.status };
};

/** Every HU of the project's plans as `{id, name, refs, status}`. */
export async function planCards(projectDir) {
  const plans = await Promise.all((await listPlans(projectDir)).map((m) => loadPlan(projectDir, m.planId)));
  return plans.flatMap((p) => (p?.hus ?? []).map(planCard));
}

/** Whether a file of the plans directory is a plan that could not be read: one listPlans set aside, or one it could not. */
async function isBrokenPlan(dir, file) {
  if (file.includes(".json.corrupt-")) return true;
  if (!file.endsWith(".json")) return false;
  try { JSON.parse(await fs.readFile(path.join(dir, file), "utf8")); return false; } catch { return true; }
}

/** listPlans gives no plans for a directory it cannot read, and leaves out a broken one: here both throw, naming the path. */
async function assertPlansRead(projectDir, { everyPlan }) {
  const dir = plansDir(projectDir);
  let files;
  try { files = await fs.readdir(dir); } catch (err) {
    if (err.code === "ENOENT") return;
    throw new Error(`the plans in ${dir} cannot be read (${err.code})`, { cause: err });
  }
  for (const file of everyPlan ? files : []) {
    if (await isBrokenPlan(dir, file)) throw new Error(`the plan ${path.join(dir, file)} cannot be read: repair it or delete it`);
  }
}

/** HU-6370: every id, name and reference of the local plans' cards; throws when any plan was not read, also with a shared board: it may hold the card asked for. */
export async function localCardIds(projectDir) {
  const cards = await planCards(projectDir);
  await assertPlansRead(projectDir, { everyPlan: true });
  return cards.flatMap((c) => [c.id, c.name, ...c.refs]);
}

/**
 * HU-6370: what boardGate (src/review/board-pending.js) may read about HU-N in number N of GitHub. On a GitHub board HU-N is
 * issue N of `boardRepo`. On any other it is not, and `isBoardId` says which ids are its own: every one when its manager gives
 * no id format, none on the local board, whose cards are in the plans. `boardRepo` null: the board or its manager was not read.
 */
export async function issueLookup(projectDir, deps = {}) {
  try {
    const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
    if (board.backend === "github") return { boardRepo: board.repo };
    if (board.backend === "local") return { isBoardId: () => false };
    const manager = deps.manager ?? await loadManager(board, { projectDir });
    return { isBoardId: (id) => manager.isId?.(id) ?? true };
  } catch { return { boardRepo: null }; }
}

/** HU-6032: the cards of the board the project uses, as `{id, name, refs, status}`; throws when the board was not read (a stale local copy is not). */
export async function listBoardCards(projectDir, deps = {}) {
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  const cards = await planCards(projectDir);
  // With a shared board a broken plan may be an old mirror of it: the board itself is read below.
  await assertPlansRead(projectDir, { everyPlan: board.backend === "local" });
  if (board.backend === "local") return cards;
  const manager = deps.manager ?? await loadManager(board, { projectDir, board: { listHus: deps.listTeamHus } });
  (deps.pinGhIdentity ?? pinGhIdentity)({ projectDir });
  const { rows, source, updatedAt } = await (deps.cache?.list ?? listWithCache)({ projectDir, file: boardKey(board).cacheFile, list: manager.list });
  if (source === "cache") throw new Error(`the board could not be reached; only its local copy of ${updatedAt ?? "an unknown date"} is available`);
  return withShared(rows.map((h) => ({ id: h.short_id, name: h.short_id, refs: refsOf(h.ref), status: h.status })), cards);
}

const keyOf = (id) => String(id ?? "").toUpperCase();

/**
 * The shared cards, then the plans' own. A plan's card with the id or short id of a shared one is the same card, maybe a
 * stale mirror: the shared status wins, and the shared card takes the ids and references only the plan knows.
 */
function withShared(shared, planned) {
  const refsByKey = new Map(shared.map((c) => [keyOf(c.id), new Set(c.refs)]));
  const sharedKey = (c) => [c.id, c.name].map(keyOf).find((key) => refsByKey.has(key));
  const own = planned.filter((c) => {
    const refs = refsByKey.get(sharedKey(c));
    for (const ref of refs ? [c.id, ...c.refs] : []) refs.add(ref);
    return !refs;
  });
  return [...shared.map((c) => ({ ...c, refs: [...refsByKey.get(keyOf(c.id))].filter((ref) => keyOf(ref) !== keyOf(c.id)) })), ...own];
}

/** HU-6014: the card as findBoardHu reads it, the shared board first; null when no board holds it. */
export async function lookupBoardHu(projectDir, ref, deps = {}) {
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  // The id format is the manager's.
  const manager = board.backend === "local" ? null : (deps.manager ?? await loadManager(board, { projectDir, board: { listHus: deps.listTeamHus } }));
  if (manager?.isId(ref)) {
    (deps.pinGhIdentity ?? pinGhIdentity)({ projectDir });
    const { rows } = await (deps.cache?.list ?? listWithCache)({ projectDir, file: boardKey(board).cacheFile, list: manager.list });
    const hu = rows.find((h) => h.short_id.toUpperCase() === ref.toUpperCase());
    if (hu) return hu;
  }
  return planHu(projectDir, ref, deps);
}

export async function findBoardHu(projectDir, ref, deps = {}) {
  const hu = await lookupBoardHu(projectDir, ref, deps);
  if (!hu) throw new Error(`HU ${ref} is not on the HU Board — kj hu list shows its cards`);
  return hu;
}
