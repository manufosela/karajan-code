// HU-6393: a side may pass a review thread it cannot fix to the other side.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD, SRC, TEST, TEST_V1, mkLaunch, mkThread, roleFn, setupPrCycleFixture } from "../_helpers/pr-cycle-fixture.js";
import { appendCardEvent, readCardEvents } from "../../src/hu/card-events.js";
import { cycleCode } from "../../src/hu/card-cycle-steps.js";

vi.mock("../../src/agents/index.js", () => ({ createAgent: vi.fn() }));
vi.mock("../../src/agents/availability.js", () => ({ assertAgentsAvailable: vi.fn() }));
vi.mock("../../src/prompts/coder.js", () => ({ buildCoderPrompt: vi.fn(async ({ task }) => task) }));
vi.mock("../../src/commands/rag.js", () => ({ ragQueryCommand: vi.fn(async () => []) }));
vi.mock("../../src/hu/take-card.js", async (orig) => ({ ...(await orig()), takeCard: vi.fn() }));

const [{ createAgent }, { prCommand }, { codeCommand }, { testAuthorCommand }] = await Promise.all([
  import("../../src/agents/index.js"), import("../../src/commands/pr.js"),
  import("../../src/commands/code.js"), import("../../src/commands/test-author.js"),
]);
let fx;
beforeEach(async () => { fx = await setupPrCycleFixture(); });
afterEach(() => { fx.cleanup(); });

async function prepare(side, threads = null) {
  fx.writeContract();
  const head = await fx.commitApproved("feat: MARKER_SETUP", { [SRC]: "export const a = 1;\n", [TEST]: TEST_V1 });
  const items = threads ?? [mkThread("PRRT_6393", side === "tester" ? TEST : SRC)];
  fx.openPrFixture(items);
  appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: items.map((t) => ({ id: t.id, side })), head });
}

async function answer(side, value, edit = false) {
  const launch = mkLaunch();
  const runTask = vi.fn(async () => {
    if (edit) fx.put(side === "tester" ? TEST : SRC, "// MARKER_CHANGED\n");
    return { ok: true, exitCode: 0, provider: side === "tester" ? "gemini" : "claude", output: JSON.stringify(value) };
  });
  const flags = { card: CARD, retry: true, cycle: true, base: "main" };
  const result = side === "tester"
    ? await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: () => ({ runTask }), launch } })
    : await (createAgent.mockImplementation(() => ({ runTask })), codeCommand({ task: null, config: fx.cfg(), logger: fx.logger, flags: { ...flags, brief: true }, deps: { launch } }));
  return { result, launch };
}

const cannotFix = (finding = "PRRT_6393", reason = "MARKER_SCOPE_REASON") => ({ cannotFix: { finding, reason } });

describe("HU-6393 review thread cannot-fix answers", () => {
  it("rejects a tester refusal of a historical handover that was not shown in this non-retry run", async () => {
    const head = fx.git("rev-parse", "HEAD").trim();
    appendCardEvent(fx.repo, CARD, { command: `kj pr --card ${CARD} --cycle`, threads: [{ id: "PRRT_6393", side: "tester" }], head });
    const launch = mkLaunch();
    const result = await testAuthorCommand({ config: fx.cfg(), logger: fx.logger, flags: { card: CARD, cycle: true, base: "main" }, deps: { assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})), takeCard: vi.fn(), createAgent: () => ({ runTask: vi.fn(async () => ({ ok: true, output: JSON.stringify(cannotFix()) })) }), launch } });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toMatch(/PRRT_6393/);
    expect(JSON.stringify(result)).toMatch(/handed|shown/i);
    expect(readCardEvents(fx.repo, CARD).some((event) => event.cannotFix)).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  });

  it.each([[[], false], [["PRRT_6393"], true]])("accepts a coder refusal only when this run handed it the thread: %j", async (handed, accepted) => {
    await prepare("coder");
    const launch = mkLaunch();
    const result = await cycleCode({ config: fx.cfg(), flags: { card: CARD, cycle: true, retry: true, base: "main" }, deps: { launch }, run: async () => ({ ok: true, output: JSON.stringify(cannotFix()), handed }) });
    expect(result.ok).toBe(accepted);
    expect(readCardEvents(fx.repo, CARD).some((event) => event.cannotFix?.finding === "PRRT_6393")).toBe(accepted);
    if (accepted) expect(launch.mock.calls[0]?.[0]?.command).toContain("kj pr ");
    else { expect(JSON.stringify(result)).toMatch(/PRRT_6393/); expect(JSON.stringify(result)).toMatch(/handed|shown/i); expect(launch).not.toHaveBeenCalled(); }
  });
  it.each([["tester", "coder"], ["coder", "tester"]])("records a %s refusal and hands the thread with its reason to the %s", async (side, other) => {
    await prepare(side);
    const { launch } = await answer(side, cannotFix());
    const events = readCardEvents(fx.repo, CARD);
    const serialized = JSON.stringify(events);
    expect(serialized).toContain("PRRT_6393");
    expect(serialized).toContain("MARKER_SCOPE_REASON");
    expect(serialized).toContain(side);
    expect(launch.mock.calls[0]?.[0]?.command).toContain("kj pr ");
    const next = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: next } });
    expect(next.mock.calls[0]?.[0]?.command).toContain(other === "coder" ? "kj code " : "kj test ");
    expect(readCardEvents(fx.repo, CARD).at(-1).threads).toContainEqual(expect.objectContaining({ id: "PRRT_6393", side: other }));
  });

  it.each(["tester", "coder"])("rejects a %s answer accompanied by file changes", async (side) => {
    await prepare(side);
    const { result, launch } = await answer(side, cannotFix(), true);
    expect(JSON.stringify(result)).toMatch(/chang|file/i);
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(["tester", "coder"])("rejects a %s answer naming an unhanded thread", async (side) => {
    await prepare(side);
    const { result, launch } = await answer(side, cannotFix("PRRT_OTHER"));
    expect(JSON.stringify(result)).toMatch(/hand|thread/i);
    expect(launch).not.toHaveBeenCalled();
  });

  it.each(["tester", "coder"])("rejects a %s answer without a reason", async (side) => {
    await prepare(side);
    const { result, launch } = await answer(side, cannotFix("PRRT_6393", ""));
    expect(result.error ?? result.cycle?.reason ?? "").toMatch(/reason/i);
    expect(launch).not.toHaveBeenCalled();
  });

  it("routes only the refused thread to the other side and preserves the other hand-over", async () => {
    await prepare("coder", [mkThread("PRRT_6393", SRC), mkThread("PRRT_6394", SRC)]);
    await answer("coder", cannotFix());
    const next = mkLaunch();
    await prCommand({ config: fx.cfg(), flags: { card: CARD, cycle: true, base: "main" }, deps: { runRole: roleFn(), launch: next } });
    const events = readCardEvents(fx.repo, CARD);
    expect(events.at(-1).threads).toContainEqual(expect.objectContaining({ id: "PRRT_6393", side: "tester" }));
    expect(events.at(-1).threads).not.toContainEqual(expect.objectContaining({ id: "PRRT_6394", side: "tester" }));
  });
});
