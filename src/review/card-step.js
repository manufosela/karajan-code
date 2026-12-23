// HU-5831 (ADR 0087): kj review --staged and kj solomon follow the card's table (src/hu/card-flow.js), which absorbs the
// 3-rejection gate (rejected_3 admits only solomon) and HU-5826's settled diff (settled_by_solomon admits only commit).
// A branch without a local card keeps the 3-rejection gate as it was (solomonDue). Reads only, starts no agent.
import { findStepException } from "../hu/step-exception.js";
import { tableStep } from "../hu/step-gate.js";
import { solomonDue } from "./correction-rounds.js";
import { hasDispute } from "./solomon-arbitration.js";

/** The review rules the table absorbs: HU-5492's gate (rejected_3) and HU-5826's settled diff. Other states review as before. */
const REVIEW_RULES = new Set(["rejected_3", "settled_by_solomon"]);

/**
 * The table's answer on `step` for the branch's card; null with no local card, or when the state cannot be read (no
 * base branch here): then the step keeps today's gates, with a warning that says why.
 */
async function cardStep({ config, projectDir, card, step, logger }) {
  if (!card?.huId) return null;
  const gate = await tableStep({ projectDir, cardId: card.huId, step, config });
  if (gate.warning || !gate.state) logger?.warn?.(`${card.huId}: ${gate.warning ?? gate.reason}; going on with today's gates`);
  return gate.state ? gate : null;
}

async function cardlessDue(projectDir) {
  const due = await solomonDue(projectDir);
  return due && { reviewer: "solomon-due", reason: due };
}

/**
 * Why kj review --staged may not run now, as { reviewer, reason }, or null. A settled diff's refusal carries `settled`:
 * the caller gives it only when the ruling's evidence still opens the commit; else that evidence is refreshed (HU-5835).
 * HU-5833: `exception`, the user's signed one for this diff (kj step-except) or null: the caller spends it before its reviewer.
 */
export async function reviewRefusal({ config, projectDir, card, logger }) {
  const gate = await cardStep({ config, projectDir, card, step: "review", logger });
  if (!gate) return cardlessDue(projectDir);
  if (gate.legal || !REVIEW_RULES.has(gate.state)) return null;
  const exception = findStepException(projectDir, { card: card.huId, step: "review" });
  return gate.state === "rejected_3"
    ? { reviewer: "solomon-due", reason: gate.reason, exception }
    : { reviewer: "card-flow", reason: gate.reason, settled: true, exception };
}

/**
 * Why kj solomon may not run now on `diff`, or null: on a card's branch the table refuses only with nothing to arbitrate.
 * Its state reads the whole tree, so a reviewed rejection with other work beside it is still disputed (codex on #5898).
 */
export async function solomonRefusal({ config, projectDir, card, diff, logger }) {
  const gate = await cardStep({ config, projectDir, card, step: "solomon", logger });
  if (!gate || gate.legal || (await hasDispute(projectDir, diff))) return null;
  return `nothing to arbitrate: ${gate.reason}`;
}
