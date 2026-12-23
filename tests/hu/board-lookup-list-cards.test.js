import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listBoardCards, planCards, REF_SEPARATOR } from "../../src/hu/board-lookup.js";
import { savePlan } from "../../src/plan/plan-store.js";

let dir, plansDir, previousPlansDir;

beforeEach(() => {
  previousPlansDir = process.env.KJ_PLANS_DIR;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-cards-project-"));
  plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-cards-plans-"));
  process.env.KJ_PLANS_DIR = plansDir;
});

afterEach(() => {
  if (previousPlansDir === undefined) delete process.env.KJ_PLANS_DIR;
  else process.env.KJ_PLANS_DIR = previousPlansDir;
  for (const tmp of [dir, plansDir]) fs.rmSync(tmp, { recursive: true, force: true });
});

const seed = (hus) => savePlan(dir, { planId: "plan-cards", version: 2, hus });
const shared = (list) => ({
  boardConfig: async () => ({ backend: "github", repo: "example/project" }),
  manager: { list },
  pinGhIdentity: () => {},
  cache: { list: async ({ list: read }) => ({ rows: await read(), source: "live" }) },
});

describe("listBoardCards", () => {
  it("returns local plan cards with split external references and statuses", async () => {
    await seed([
      { id: "MARKER_LOCAL", external_ref: "MARKER_TRACKER · MARKER_ISSUE", status: "running" },
      { id: "MARKER_OTHER", status: "done" },
    ]);
    expect(await listBoardCards(dir, { boardConfig: async () => ({ backend: "local" }) })).toEqual([
      { id: "MARKER_LOCAL", name: "MARKER_LOCAL", refs: ["MARKER_TRACKER", "MARKER_ISSUE"], status: "running" },
      { id: "MARKER_OTHER", name: "MARKER_OTHER", refs: [], status: "done" },
    ]);
  });

  it("combines shared board rows with cards present only in local plans", async () => {
    await seed([{ id: "MARKER_LOCAL", external_ref: "MARKER_LOCAL_REF", status: "pending" }]);
    const deps = shared(async () => [{ short_id: "MARKER_SHARED", ref: "MARKER_SHARED_REF", status: "running" }]);
    expect(await listBoardCards(dir, deps)).toEqual([
      { id: "MARKER_SHARED", name: "MARKER_SHARED", refs: ["MARKER_SHARED_REF"], status: "running" },
      { id: "MARKER_LOCAL", name: "MARKER_LOCAL", refs: ["MARKER_LOCAL_REF"], status: "pending" },
    ]);
  });

  it("uses the shared status once when a local mirror has the same id", async () => {
    await seed([{ id: "MARKER_CARD", external_ref: "MARKER_REF", status: "running" }]);
    const deps = shared(async () => [{ short_id: "MARKER_CARD", ref: "MARKER_REF", status: "done" }]);
    expect(await listBoardCards(dir, deps)).toEqual([{ id: "MARKER_CARD", name: "MARKER_CARD", refs: ["MARKER_REF"], status: "done" }]);
  });

  it("uses the shared card when a stale local mirror has the same short id", async () => {
    await seed([{ id: "MARKER_GENERATED", short_id: "HU-7", status: "running" }]);
    const deps = shared(async () => [{ short_id: "HU-7", status: "done" }]);
    expect(await listBoardCards(dir, deps)).toEqual([{ id: "HU-7", name: "HU-7", refs: [], status: "done" }]);
  });

  it("includes a local card's short id among its references and uses it as its name", async () => {
    await seed([{ id: "MARKER_GENERATED", short_id: "HU-0001", external_ref: `MARKER_TRACKER${REF_SEPARATOR}MARKER_ISSUE`, status: "running" }]);
    const cards = await planCards(dir);
    expect(cards).toEqual([{ id: "MARKER_GENERATED", name: "HU-0001", refs: expect.arrayContaining(["HU-0001", "MARKER_TRACKER", "MARKER_ISSUE"]), status: "running" }]);
    expect(await listBoardCards(dir, { boardConfig: async () => ({ backend: "local" }) })).toEqual(cards);
  });

  it("rejects a cached board and includes the copy date", async () => {
    const deps = shared(async () => []);
    deps.cache.list = async () => ({ rows: [], source: "cache", updatedAt: "2026-12-20T00:00:00Z" });
    await expect(listBoardCards(dir, deps)).rejects.toThrow("2026-12-20T00:00:00Z");
  });

  it("propagates a manager's error", async () => {
    const error = new Error("MARKER_MANAGER_FAILURE");
    const deps = shared(async () => { throw error; });
    await expect(listBoardCards(dir, deps)).rejects.toBe(error);
  });
});
