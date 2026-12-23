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
