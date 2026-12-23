// HU-6014: the task type of a card, read where kj test reads the card (resolveCardContext): a HU Board id from its board,
// the shared one first (findBoardHu). Any other ref is an external board's card, never read from there: only a plan holds it.
import { HU_BOARD_ID, lookupBoardHu, planHu } from "./board-lookup.js";

/** The card's task_type, or null when no board holds the card or it has none. A board that cannot be read throws. */
export async function taskTypeOf(projectDir, cardId, deps = {}) {
  const hu = await (HU_BOARD_ID.test(cardId) ? lookupBoardHu : planHu)(projectDir, cardId, deps);
  return hu?.task_type ?? null;
}
