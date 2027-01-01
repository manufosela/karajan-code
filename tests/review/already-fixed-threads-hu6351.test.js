import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CARD, SRC, mkThread, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { backToSide, settleThreads } from "../../src/review/pr-threads.js";
let fx, head;
const ids = ["PRRT_1", "PRRT_2", "PRRT_3"];
const answers = () => ids.map((finding) => ({ finding, commit: head, test: `tests/a.test.js: MARKER_CASE_${finding}` }));
const reviewer = (threads) => vi.fn(async () => ({ ok: true, output: JSON.stringify({ threads }) }));
const settle = (askReviewer, askSolomon = vi.fn()) => settleThreads({ projectDir: fx.repo, cardId: CARD, pr: 77, author: "MARKER_AUTHOR", askReviewer, askSolomon });
const record = () => { appendCardEvent(fx.repo, CARD, { threads: ids.map((id) => ({ id, side: "coder" })), head }); appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, alreadyFixed: answers() }); };
beforeEach(async () => { fx = await setupPrCycleFixture(); head = await fx.commitApproved("fix: MARKER_EXISTING", { [SRC]: "export const a = 1;\n" }); fx.openPrFixture(ids.map((id) => mkThread(id, SRC))); record(); });
afterEach(() => fx.cleanup());
it("reviews all fixed threads together and resolves each with its evidence", async () => {
  const askReviewer = reviewer(ids.map((id) => ({ id, stands: false, reason: "MARKER_CONFIRMED" }))), askSolomon = vi.fn();
  const result = await settle(askReviewer, askSolomon); const state = fx.readFx();
  expect(askReviewer).toHaveBeenCalledTimes(1); const prompt = askReviewer.mock.calls[0][0].prompt;
  for (const answer of answers()) { expect(prompt).toContain(`MARKER_BODY_${answer.finding}`); expect(prompt).toContain(answer.commit); expect(prompt).toContain(answer.test); }
  expect(result).toMatchObject({ answered: 3, resolved: 3, open: [] }); expect(askSolomon).not.toHaveBeenCalled();
  for (const answer of answers()) { const reply = state.replies.find((r) => r.commentId === 100 + Number(answer.finding.slice(-1))); expect(reply.body).toContain(answer.commit.slice(0, 7)); expect(reply.body).toContain(answer.test); }
});
it("returns only the comment that still stands to the coder", async () => {
  const ask = reviewer(ids.map((id) => ({ id, stands: id === ids[1], reason: "MARKER_STILL_STANDS" })));
  const result = await settle(ask); expect(result.resolved).toBe(2); expect(result.open).toHaveLength(1);
  expect(result.open[0]).toMatchObject({ id: ids[1], why: expect.stringContaining("MARKER_STILL_STANDS") }); expect(backToSide(result.open[0].why)).toBe(true);
});
it.each(["missing", "invalid", "failure"])("keeps unreviewed threads open on %s reviewer output", async (kind) => {
  const ask = vi.fn(async () => kind === "failure" ? { ok: false, error: "MARKER_FAILURE" } : { ok: true, output: kind === "invalid" ? "MARKER_UNREADABLE" : JSON.stringify({ threads: ids.slice(0, 2).map((id) => ({ id, stands: false, reason: "MARKER_OK" })) }) });
  const result = await settle(ask); expect(ask).toHaveBeenCalledTimes(1); expect(result.open.some((item) => item.id === ids[2] && item.why)).toBe(true); expect(fx.readFx().threads.find((t) => t.id === ids[2]).isResolved).toBe(false);
});
it("keeps security findings for a person without asking either role", async () => {
  fx.writeFx({ threads: [mkThread(ids[0], SRC, { body: "Possible SQL injection vulnerability" })] }); const ask = vi.fn(), solomon = vi.fn(); const result = await settle(ask, solomon);
  expect(result.open[0].why).toMatch(/security/i); expect(ask).not.toHaveBeenCalled(); expect(solomon).not.toHaveBeenCalled(); expect(fx.readFx().threads[0].isResolved).toBe(false);
});
it("does not settle confirmations when the pushed head moves during review", async () => {
  const ask = vi.fn(async () => { await fx.commitApproved("fix: MARKER_MOVED", { [SRC]: "export const a = 2;\n" }); fx.git("push", "-q"); return { ok: true, output: JSON.stringify({ threads: ids.map((id) => ({ id, stands: false, reason: "MARKER_OK" })) }) }; });
  const result = await settle(ask); expect(ask).toHaveBeenCalledTimes(1); expect(result.resolved).toBe(0); expect(fx.readFx().replies ?? []).toEqual([]);
});
it("settles an approved solvedThreads commit without another review", async () => {
  head = await fx.commitApproved("fix: MARKER_SOLVED", { [SRC]: "export const a = 3;\n" }, [ids[0]]); fx.openPrFixture([mkThread(ids[0], SRC)]); const ask = vi.fn();
  const result = await settle(ask); expect(result.resolved).toBe(1); expect(ask).not.toHaveBeenCalled();
});
it.each(["alreadyFixed", "dispute"])("honors a newer cannotFix over %s in the same hand-over", async (kind) => {
  if (kind === "dispute") appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, dispute: { against: "reviewer", finding: ids[1], position: "MARKER_DISPUTE" } });
  appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, cannotFix: { finding: ids[1], side: "coder", reason: "MARKER_REFUSAL_REASON" } });
  const ask = reviewer(ids.filter((id) => id !== ids[1]).map((id) => ({ id, stands: false, reason: "MARKER_CONFIRMED" }))), solomon = vi.fn();
  const result = await settle(ask, solomon);
  expect(ask).toHaveBeenCalledTimes(1); expect(ask.mock.calls[0][0].prompt).not.toContain(`MARKER_BODY_${ids[1]}`);
  expect(solomon).not.toHaveBeenCalled(); expect(result.resolved).toBe(2);
  expect(result.open).toEqual(expect.arrayContaining([expect.objectContaining({ id: ids[1], side: "tester", why: expect.stringContaining("MARKER_REFUSAL_REASON") })]));
  expect(backToSide(result.open.find((item) => item.id === ids[1]).why)).toBe(true);
  expect(fx.readFx().threads.find((thread) => thread.id === ids[1]).isResolved).toBe(false);
});
it("reviews a newer fixed answer after a refusal and returns a standing comment to the coder", async () => {
  appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, cannotFix: { finding: ids[1], side: "coder", reason: "MARKER_OLD_REFUSAL" } });
  appendCardEvent(fx.repo, CARD, { command: `kj code --card ${CARD} --retry --cycle`, alreadyFixed: [answers()[1]] });
  const ask = reviewer(ids.map((id) => ({ id, stands: id === ids[1], reason: "MARKER_STILL_STANDS" }))), solomon = vi.fn();
  const result = await settle(ask, solomon);
  expect(ask).toHaveBeenCalledTimes(1); expect(ask.mock.calls[0][0].prompt).toContain(`MARKER_BODY_${ids[1]}`); expect(solomon).not.toHaveBeenCalled();
  expect(result.resolved).toBe(2); expect(result.open).toEqual(expect.arrayContaining([expect.objectContaining({ id: ids[1], side: "coder", why: expect.stringContaining("MARKER_STILL_STANDS") })]));
  expect(fx.readFx().threads.find((thread) => thread.id === ids[1]).isResolved).toBe(false);
});
