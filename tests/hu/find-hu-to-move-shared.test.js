// HU-5904: board sync reuses findHuToMove (exported from kj hu), so the ambiguity it reports is the one kj hu move gives.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findHuToMove } from "../../src/commands/hu.js";
import { resolveActiveBoards, syncCardBoard } from "../../src/hu/board-sync.js";
import { loadPlan, savePlan } from "../../src/plan/plan-store.js";

let dir, plansDir, plansEnv;

beforeEach(() => {
  plansEnv = process.env.KJ_PLANS_DIR;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5904-find-")));
  plansDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5904-plans-")));
  process.env.KJ_PLANS_DIR = plansDir;
});

afterEach(() => {
  if (plansEnv === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = plansEnv;
  for (const tmp of [dir, plansDir]) fs.rmSync(tmp, { recursive: true, force: true });
});

// listPlans lists the newest plan first: a later createdAt puts a plan ahead of the others.
const seed = (planId, id, { shortId = "HU-9", createdAt = "2026-12-20T00:00:00Z" } = {}) =>
  savePlan(dir, { planId, version: 2, createdAt, hus: [{ id, short_id: shortId, title: id, status: "pending" }] });

describe("findHuToMove as board sync reuses it (HU-5904)", () => {
  it("names every candidate when a short id repeats between plans", async () => {
    await seed("p-a", "hu_a", { createdAt: "2026-12-20T00:01:00Z" });
    await seed("p-b", "hu_b");
    await expect(findHuToMove(dir, "HU-9")).rejects.toThrow(/ambiguous.*hu_a.*hu_b.*full id/);
  });

  it("the canonical id picks its own card", async () => {
    await seed("p-a", "hu_a");
    await seed("p-b", "hu_b");
    expect((await findHuToMove(dir, "hu_b")).hu.id).toBe("hu_b");
  });

  it("board sync moves the card a canonical id names, not a card listed before it whose short id is that id", async () => {
    await seed("p-canonical", "hu_b");
    await seed("p-colliding", "hu_a", { shortId: "hu_b", createdAt: "2026-12-20T00:01:00Z" });
    const logger = { warn: vi.fn(), info: vi.fn() };
    const res = await syncCardBoard({ projectDir: dir, cardId: "hu_b", state: "code_written", logger, deps: { boardConfig: async () => ({ backend: "local" }) } });

    expect(res.warnings).toEqual([]);
    expect((await loadPlan(dir, "p-canonical")).hus[0]).toMatchObject({ id: "hu_b", status: "running", card_state: "code_written" });
    expect((await loadPlan(dir, "p-colliding")).hus[0]).toMatchObject({ id: "hu_a", status: "pending" });
    expect((await loadPlan(dir, "p-colliding")).hus[0].card_state).toBeUndefined();
  });

  it("a card no plan holds is nothing to move on the HU Board: no warning, and no plan written", async () => {
    await seed("p-a", "hu_a");
    const logger = { warn: vi.fn(), info: vi.fn() };
    const res = await syncCardBoard({ projectDir: dir, cardId: "HU-404", state: "code_written", logger, deps: { boardConfig: async () => ({ backend: "local" }) } });

    expect(res.warnings).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith("HU-404 is not on the HU Board: nothing to move");
    expect((await loadPlan(dir, "p-a")).hus[0].status).toBe("pending");
  });

  it("the HU Board throws, writing no plan, any error of findHuToMove other than not found", async () => {
    await seed("p-a", "hu_a", { createdAt: "2026-12-20T00:01:00Z" });
    await seed("p-b", "hu_b");
    const [huBoard] = await resolveActiveBoards({ projectDir: dir, deps: { boardConfig: async () => ({ backend: "local" }) } });

    expect(huBoard.kind).toBe("hu-board");
    await expect(huBoard.move("HU-9", "running", { state: "code_written" })).rejects.toThrow(/ambiguous.*hu_a.*hu_b/);
    for (const planId of ["p-a", "p-b"]) expect((await loadPlan(dir, planId)).hus[0].status).toBe("pending");
  });
});
