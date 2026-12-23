import { describe, expect, it, vi } from "vitest";
import { HU_BOARD_ID, lookupBoardHu, planHu } from "../../src/hu/board-lookup.js";

describe("HU-6014 board lookup exports", () => {
  it("recognizes HU board references independently of case", () => {
    expect(HU_BOARD_ID.test("HU-6014")).toBe(true);
    expect(HU_BOARD_ID.test("hu-6014")).toBe(true);
    expect(HU_BOARD_ID.test("MARKER-HU-6014")).toBe(false);
  });

  it("finds a plan card by its id or short id across plans", async () => {
    const card = { id: "MARKER_ID", short_id: "HU-6014", task_type: "add-tests" };
    const deps = {
      listPlans: vi.fn(async () => [{ planId: "MARKER_FIRST" }, { planId: "MARKER_SECOND" }]),
      loadPlan: vi.fn(async (_dir, id) => ({ hus: id === "MARKER_SECOND" ? [card] : [] })),
    };
    expect(await planHu("/project", "MARKER_ID", deps)).toEqual(card);
    expect(await planHu("/project", "HU-6014", deps)).toEqual(card);
    expect(await planHu("/project", "MARKER_MISSING", deps)).toBeNull();
  });

  it("prefers a shared board card to its local plan mirror", async () => {
    const shared = { short_id: "HU-6014", task_type: "add-tests" };
    const listPlans = vi.fn(async () => [{ planId: "MARKER_PLAN" }]);
    const pinGhIdentity = vi.fn();
    const deps = {
      boardConfig: async () => ({ backend: "github", repo: "example/project" }),
      manager: { isId: (ref) => /^hu-/i.test(ref), list: vi.fn() },
      cache: { list: vi.fn(async () => ({ rows: [shared] })) },
      pinGhIdentity, listPlans,
      loadPlan: async () => ({ hus: [{ short_id: "HU-6014", task_type: "sw" }] }),
    };
    expect(await lookupBoardHu("/project", "hu-6014", deps)).toEqual(shared);
    expect(pinGhIdentity).toHaveBeenCalledWith({ projectDir: "/project" });
    expect(listPlans).not.toHaveBeenCalled();
  });

  it("falls back to the plan when the shared board has no matching card", async () => {
    const card = { id: "MARKER_ID", short_id: "HU-6014", task_type: "add-tests" };
    const deps = {
      boardConfig: async () => ({ backend: "github", repo: "example/project" }),
      manager: { isId: () => true, list: vi.fn() },
      cache: { list: async () => ({ rows: [] }) }, pinGhIdentity: () => {},
      listPlans: async () => [{ planId: "MARKER_PLAN" }],
      loadPlan: async () => ({ hus: [card] }),
    };
    expect(await lookupBoardHu("/project", "HU-6014", deps)).toEqual(card);
    expect(await lookupBoardHu("/project", "HU-404", deps)).toBeNull();
  });
});
