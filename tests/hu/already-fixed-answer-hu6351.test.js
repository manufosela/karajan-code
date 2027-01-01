import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CARD, SRC, mkLaunch, mkThread, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));
const [{ createAgent }, { codeCommand }] = await Promise.all([import("../../src/agents/index.js"), import("../../src/commands/code.js")]);
let fx, head, prompt;
const fixed = (finding, commit = head, test = "tests/a.test.js: MARKER_CASE") => ({ finding, commit, test });
const hand = (ids) => appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: ids.map((id) => ({ id, side: "coder" })), head });
const code = async (answers, change = false, launch = mkLaunch()) => {
  createAgent.mockImplementation(() => ({ runTask: vi.fn(async (args) => { prompt = args.prompt; if (change) fx.put(SRC, "export const a = 9;\n"); return { ok: true, exitCode: 0, provider: "claude", output: `MARKER_PROSE\n${JSON.stringify({ alreadyFixed: answers })}` }; }) }));
  const result = await codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { card: CARD, brief: true, retry: true, cycle: true, base: "main" }, deps: { launch } });
  return { result, launch, event: readCardEvents(fx.repo, CARD).at(-1) };
};
beforeEach(async () => { fx = await setupPrCycleFixture(); fx.writeContract(); head = await fx.commitApproved("fix: MARKER_FIXED", { [SRC]: "export const a = 1;\n" }); fx.openPrFixture(["PRRT_1", "PRRT_2", "PRRT_3", "PRRT_4", "PRRT_5"].map((id) => mkThread(id, SRC))); });
afterEach(() => fx.cleanup());

it("records several fixed answers without changes and advances to the PR", async () => {
  hand(["PRRT_1", "PRRT_2"]); const answers = [fixed("PRRT_1"), fixed("PRRT_2")];
  const launch = vi.fn(async () => { appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, stop: "done" }); return { ok: true, exitCode: 0 }; });
  await code(answers, false, launch); const event = readCardEvents(fx.repo, CARD).findLast((item) => item.alreadyFixed);
  expect(event.alreadyFixed).toEqual(answers); expect(event.dispute).toBeUndefined(); expect(event.answersOnly).toBe(true);
  expect(launch.mock.calls[0]?.[0]?.command).toBe(`kj pr --card ${CARD} --cycle --base main`); expect(process.exitCode).toBe(0);
});
it("marks a successful child with no event as an anomaly and exits nonzero", async () => {
  hand(["PRRT_1"]); const launch = vi.fn(async () => ({ ok: true, exitCode: 0 }));
  await code([fixed("PRRT_1")], false, launch);
  expect(readCardEvents(fx.repo, CARD).at(-1)).toMatchObject({ stop: "anomaly" }); expect(process.exitCode).toBe(1);
});
it("exits nonzero when the child writes an event without a stop", async () => {
  hand(["PRRT_1"]); const launch = vi.fn(async () => { appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, outcome: "MARKER_PAUSED" }); return { ok: true, exitCode: 0 }; });
  await code([fixed("PRRT_1")], false, launch);
  expect(readCardEvents(fx.repo, CARD).at(-1).stop).toBeUndefined(); expect(process.exitCode).toBe(1);
});
it.each(["change", "refused"])("exits nonzero when a %s hand-over reports no end", async (kind) => {
  hand(["PRRT_1"]); const launch = vi.fn(async () => ({ ok: true, exitCode: 0 }));
  await code(kind === "change" ? [fixed("PRRT_1")] : [fixed("PRRT_1", "MARKER_NOT_PUSHED")], kind === "change", launch);
  expect(process.exitCode).toBe(1);
});
it("refuses invalid answers individually while retaining the valid answer", async () => {
  hand(["PRRT_1", "PRRT_2", "PRRT_3", "PRRT_4"]);
  const answers = [{ finding: "PRRT_1", test: "MARKER_TEST" }, { finding: "PRRT_2", commit: head }, fixed("PRRT_5"), fixed("PRRT_3", "MARKER_NOT_PUSHED"), fixed("PRRT_4")];
  const { event } = await code(answers);
  expect(event.alreadyFixed).toEqual([answers[4]]); expect(event.refusedFixed).toEqual(expect.arrayContaining(answers.slice(0, 4).map(({ finding }) => expect.objectContaining({ finding, problem: expect.any(String) }))));
  expect(event.refusedFixed).toHaveLength(4); expect(event.dispute).toBeUndefined();
  const output = [...console.log.mock.calls, ...console.warn.mock.calls, ...console.error.mock.calls].flat().join(" ");
  for (const answer of answers.slice(0, 4)) expect(output).toContain(answer.finding);
});
it("retains a fixed answer alongside a code change and advances to review", async () => {
  hand(["PRRT_1", "PRRT_2"]); const answer = fixed("PRRT_2"); const { event, launch } = await code([answer], true);
  expect(event.alreadyFixed).toEqual([answer]); expect(launch.mock.calls[0]?.[0]?.command).toMatch(/kj review .*--cycle/);
});
it("explains the fixed-answer format in the handed-thread brief", async () => {
  hand(["PRRT_1"]); await code([fixed("PRRT_1")]);
  expect(prompt).toContain("alreadyFixed"); expect(prompt).toContain("finding"); expect(prompt).toContain("commit"); expect(prompt).toContain("test");
});
