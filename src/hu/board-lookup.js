/**
 * KJC-BUG-0454: one card of the HU Board, read where `kj hu` keeps it. `kj code --card`
 * looked in the old kj run store, so every card `kj hu add` created was "not found".
 * Shared board: the GitHub issue HU-<n>, as `kj hu list` reads it. Local board: the
 * plan backlog, by id or short id.
 */
import { listPlans, loadPlan } from "../plan/plan-store.js";
import { readBoardConfig } from "./board-config.js";
import { loadManager } from "./managers/index.js";
import { pinGhIdentity } from "./gh-identity.js";
import { listWithCache } from "./team-board-cache.js";
import { boardKey } from "./board-key.js";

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

/** HU-6032: the cards of the board the project uses, as `{id, name, refs, status}`; throws when the board was not read (a stale local copy is not). */
export async function listBoardCards(projectDir, deps = {}) {
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  const cards = await planCards(projectDir);
  if (board.backend === "local") return cards;
  const manager = deps.manager ?? await loadManager(board, { projectDir, board: { listHus: deps.listTeamHus } });
  (deps.pinGhIdentity ?? pinGhIdentity)({ projectDir });
  const { rows, source, updatedAt } = await (deps.cache?.list ?? listWithCache)({ projectDir, file: boardKey(board).cacheFile, list: manager.list });
  if (source === "cache") throw new Error(`the board could not be reached; only its local copy of ${updatedAt ?? "an unknown date"} is available`);
  const shared = rows.map((h) => ({ id: h.short_id, name: h.short_id, refs: refsOf(h.ref), status: h.status }));
  // The plans' mirror of the shared board can be stale: a shared card wins over a plan's card with its id or short id.
  const sharedIds = new Set(shared.map((c) => c.id?.toUpperCase()).filter(Boolean));
  const mirrored = (c) => [c.id, c.name].some((key) => sharedIds.has(key?.toUpperCase()));
  return [...shared, ...cards.filter((c) => !mirrored(c))];
}

export async function findBoardHu(projectDir, ref, deps = {}) {
  const board = await (deps.boardConfig ?? readBoardConfig)(projectDir);
  // The id format is the manager's.
  const manager = board.backend === "local" ? null : (deps.manager ?? await loadManager(board, { projectDir, board: { listHus: deps.listTeamHus } }));
  if (manager?.isId(ref)) {
    (deps.pinGhIdentity ?? pinGhIdentity)({ projectDir });
    const { rows } = await (deps.cache?.list ?? listWithCache)({ projectDir, file: boardKey(board).cacheFile, list: manager.list });
    const hu = rows.find((h) => h.short_id.toUpperCase() === ref.toUpperCase());
    if (hu) return hu;
  }
  for (const meta of await (deps.listPlans ?? listPlans)(projectDir)) {
    const plan = await (deps.loadPlan ?? loadPlan)(projectDir, meta.planId);
    const hu = (plan.hus || []).find((h) => h.id === ref || h.short_id === ref);
    if (hu) return hu;
  }
  throw new Error(`HU ${ref} is not on the HU Board — kj hu list shows its cards`);
}
