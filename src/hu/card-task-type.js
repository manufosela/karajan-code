// HU-6014: the task type of a card, read where kj test reads the card (resolveCardContext): a HU Board id from its board,
// the shared one first (findBoardHu). Any other ref is an external board's card, never read from there: only a plan holds it.
import { HU_BOARD_ID, lookupBoardHu, planHu } from "./board-lookup.js";
import { TASK_TYPES } from "./task-types.js";
import { createLogger } from "../utils/logger.js";

const defaultLogger = createLogger("warn");

/**
 * The card's task_type, or null when no board holds the card, it has none or one kj does not know (knownTaskType).
 * A board that cannot be read throws. deps.logger says an unknown type; without it, kj's own logger does.
 */
export async function taskTypeOf(projectDir, cardId, deps = {}) {
  const hu = await (HU_BOARD_ID.test(cardId) ? lookupBoardHu : planHu)(projectDir, cardId, deps);
  return knownTaskType(cardId, hu?.task_type, deps.logger);
}

/**
 * HU-6078: the card's type only when it is one of TASK_TYPES. A shared board's Type: line is free text (an issue
 * template's "Type: Bug"): any other value is said, naming the card, and the card is treated as one with no type.
 */
export function knownTaskType(cardId, type, logger = defaultLogger) {
  if (!type) return null;
  if (TASK_TYPES.includes(type) || type === "nocode") return type; // nocode: only a plan gives it (plan-schema.js), never kj hu add
  logger.warn(`⚠ ${cardId} has the task type ${JSON.stringify(type)}, which is not one of ${TASK_TYPES.join(", ")}: kj treats it as a card with no type`);
  return null;
}
