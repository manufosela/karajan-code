import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CARD, SRC, mkThread, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { SOLOMON_AFTER_REJECTIONS } from "../../src/review/correction-rounds.js";
import { backToSide, settleThreads } from "../../src/review/pr-threads.js";
let fx, head;
const hand = (ids) => appendCardEvent(fx.repo, CARD, { threads: ids.map((id) => ({ id, side: "coder" })), head });
const dispute = (id, position = "MARKER_SIDE_POSITION") => appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, dispute: { against: "reviewer", finding: id, position } });
const askReviewer = (stands = true) => vi.fn(async () => ({ ok: true, output: JSON.stringify({ threads: ["PRRT_1", "PRRT_2"].map((id) => ({ id, stands, reason: "MARKER_REVIEW_REASON" })) }) }));
const settle = (review, solomon) => settleThreads({ projectDir: fx.repo, cardId: CARD, pr: 77, author: "MARKER_AUTHOR", askReviewer: review, askSolomon: solomon });
beforeEach(async () => { fx = await setupPrCycleFixture(); head = await fx.commitApproved("fix: MARKER_HEAD", { [SRC]: "export const a = 1;\n" }); fx.openPrFixture([mkThread("PRRT_1", SRC), mkThread("PRRT_2", SRC)]); hand(["PRRT_1", "PRRT_2"]); });
afterEach(() => fx.cleanup());
it.each([false, true])("reviews a dispute and handles stands=%s without Solomon in the first round", async (stands) => {
  dispute("PRRT_1"); const review = askReviewer(stands), solomon = vi.fn(async () => ({ ruling: "reject", reasoning: "MARKER_RULING" })); const result = await settle(review, solomon);
  expect(review).toHaveBeenCalledTimes(1); expect(review.mock.calls[0][0].prompt).toContain("MARKER_SIDE_POSITION"); expect(solomon).not.toHaveBeenCalled();
  if (stands) { const open = result.open.find((item) => item.id === "PRRT_1"); expect(open.why).toContain("MARKER_REVIEW_REASON"); expect(backToSide(open.why)).toBe(true); }
  else expect(fx.readFx().threads.find((t) => t.id === "PRRT_1").isResolved).toBe(true);
});
it.each(["approve", "reject", "human"])("arbitrates only the thread reaching the threshold and applies %s", async (ruling) => {
  const review = askReviewer(), solomon = vi.fn(async () => ({ ruling, reasoning: "MARKER_SOLOMON_REASON" })); let result;
  for (let round = 0; round < SOLOMON_AFTER_REJECTIONS; round += 1) { dispute("PRRT_1", `MARKER_POSITION_${round}`); if (round === SOLOMON_AFTER_REJECTIONS - 1) dispute("PRRT_2"); result = await settle(review, solomon); }
  expect(solomon).toHaveBeenCalledTimes(1); expect(solomon.mock.calls[0][0]).toMatchObject({ thread: { id: "PRRT_1" }, position: `MARKER_POSITION_${SOLOMON_AFTER_REJECTIONS - 1}`, reviewerPosition: "MARKER_REVIEW_REASON" });
  expect(fx.readFx().threads.find((t) => t.id === "PRRT_1").isResolved).toBe(ruling === "approve");
  if (ruling !== "approve") expect(backToSide(result.open.find((item) => item.id === "PRRT_1").why)).toBe(ruling === "reject");
});
it("does not ask or count another round when no new side answer exists", async () => {
  dispute("PRRT_1"); const review = askReviewer(), solomon = vi.fn(async () => ({ ruling: "reject", reasoning: "MARKER_REASON" }));
  const first = await settle(review, solomon), second = await settle(review, solomon);
  expect(review).toHaveBeenCalledTimes(1); expect(solomon).not.toHaveBeenCalled(); expect(second.open).toEqual(first.open);
});
