import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueLookup, listBoardCards, localCardIds, planCards, REF_SEPARATOR } from "../../src/hu/board-lookup.js";
import { plansDir as projectPlansDir, savePlan } from "../../src/plan/plan-store.js";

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

describe("issueLookup", () => {
  it("identifies the GitHub board repository", async () => {
    const lookup = await issueLookup(dir, { boardConfig: async () => ({ backend: "github", repo: "org/board" }) });
    expect(lookup.boardRepo).toBe("org/board");
    expect(lookup.isBoardId).toBeUndefined();
  });

  it.each(["missing", "local"])("treats a %s board as local", async (kind) => {
    const deps = kind === "local" ? { boardConfig: async () => ({ backend: "local" }) } : {};
    const lookup = await issueLookup(dir, deps);
    expect(lookup.boardRepo).toBeUndefined();
    expect(lookup.isBoardId("HU-7")).toBe(false);
  });

  it("delegates identifier recognition to the manager", async () => {
    const lookup = await issueLookup(dir, { boardConfig: async () => ({ backend: "linear" }), manager: { isId: (id) => id === "HU-7" } });
    expect(lookup.boardRepo).toBeUndefined();
    expect(lookup.isBoardId("HU-7")).toBe(true);
    expect(lookup.isBoardId("ENG-7")).toBe(false);
  });

  it("accepts every identifier when the manager has no identifier predicate", async () => {
    const lookup = await issueLookup(dir, { boardConfig: async () => ({ backend: "linear" }), manager: {} });
    expect(lookup.boardRepo).toBeUndefined();
    expect(lookup.isBoardId("HU-7")).toBe(true);
    expect(lookup.isBoardId("MARKER_OTHER")).toBe(true);
  });

  it.each([
    ["configuration", { boardConfig: async () => { throw new Error("MARKER_CONFIG_FAILURE"); } }],
    ["manager", { boardConfig: async () => ({ backend: "MARKER_MISSING" }) }],
  ])("fails closed when the %s cannot be read", async (_kind, deps) => {
    const lookup = await issueLookup(dir, deps);
    expect(lookup.boardRepo).toBeNull();
    expect(lookup.isBoardId).toBeUndefined();
  });
});

describe("localCardIds", () => {
  it("includes local card ids, short ids and each external reference", async () => {
    await seed([{ id: "MARKER_LOCAL", short_id: "HU-0007", external_ref: "MARKER_TRACKER · MARKER_ISSUE" }]);
    expect(await localCardIds(dir)).toEqual(expect.arrayContaining(["MARKER_LOCAL", "HU-0007", "MARKER_TRACKER", "MARKER_ISSUE"]));
  });

  it("returns no ids when no local plans exist", async () => {
    expect(await localCardIds(dir)).toEqual([]);
  });

  it("rejects an unreadable local plan so its card is not mistaken for absent", async () => {
    await seed([]);
    const broken = path.join(projectPlansDir(dir), "MARKER_BROKEN.json");
    fs.writeFileSync(broken, "MARKER_NOT_JSON");
    await expect(localCardIds(dir)).rejects.toThrow("MARKER_BROKEN.json");
  });

  it("keeps reporting an unreadable plan on a shared board after quarantine", async () => {
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: example/project\n");
    await seed([]);
    const broken = path.join(projectPlansDir(dir), "MARKER_BROKEN.json");
    fs.writeFileSync(broken, "MARKER_NOT_JSON");

    await expect(localCardIds(dir)).rejects.toThrow("MARKER_BROKEN.json");
    expect(fs.existsSync(broken)).toBe(false);
    expect(fs.readdirSync(projectPlansDir(dir))).toEqual(expect.arrayContaining([
      expect.stringMatching(/^MARKER_BROKEN\.json\.corrupt-/),
    ]));
    await expect(localCardIds(dir)).rejects.toThrow("MARKER_BROKEN.json");
  });

  it("rejects an unreadable plans directory", async () => {
    const projectPlans = projectPlansDir(dir);
    fs.writeFileSync(projectPlans, "MARKER_NOT_A_DIRECTORY");
    await expect(localCardIds(dir)).rejects.toThrow(projectPlans);
  });
});

describe("listBoardCards", () => {
  it("returns no local cards when the project's plans directory does not exist", async () => {
    expect(fs.existsSync(projectPlansDir(dir))).toBe(false);
    expect(await listBoardCards(dir, { boardConfig: async () => ({ backend: "local" }) })).toEqual([]);
  });

  it("reports a plans path that is a file instead of a directory", async () => {
    const projectPlans = projectPlansDir(dir);
    fs.writeFileSync(projectPlans, "MARKER_NOT_A_DIRECTORY");
    await expect(listBoardCards(dir, { boardConfig: async () => ({ backend: "local" }) })).rejects.toThrow(projectPlans);
  });

  it("reports a broken local plan even after it has been set aside", async () => {
    await seed([{ id: "MARKER_GOOD", status: "running" }]);
    const broken = path.join(projectPlansDir(dir), "MARKER_BROKEN.json");
    fs.writeFileSync(broken, "MARKER_NOT_JSON");
    const deps = { boardConfig: async () => ({ backend: "local" }) };
    await expect(listBoardCards(dir, deps)).rejects.toThrow(broken);
    expect(fs.existsSync(broken)).toBe(false);
    await expect(listBoardCards(dir, deps)).rejects.toThrow("MARKER_BROKEN.json");
  });

  it("returns shared cards when a local mirror is broken", async () => {
    await seed([]);
    fs.writeFileSync(path.join(projectPlansDir(dir), "MARKER_BROKEN.json"), "MARKER_NOT_JSON");
    const deps = shared(async () => [{ short_id: "MARKER_SHARED", status: "running" }]);
    await expect(listBoardCards(dir, deps)).resolves.toEqual([
      { id: "MARKER_SHARED", name: "MARKER_SHARED", refs: [], status: "running" },
    ]);
  });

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
    await seed([{ id: "MARKER_CARD", external_ref: "MARKER_LOCAL_REF · MARKER_SHARED_REF", status: "running" }]);
    const deps = shared(async () => [{ short_id: "MARKER_CARD", ref: "MARKER_SHARED_REF", status: "done" }]);
    const cards = await listBoardCards(dir, deps);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "MARKER_CARD", name: "MARKER_CARD", status: "done" });
    expect(cards[0].refs).toHaveLength(2);
    expect(cards[0].refs).toEqual(expect.arrayContaining(["MARKER_SHARED_REF", "MARKER_LOCAL_REF"]));
    expect(cards[0].refs).not.toContain("MARKER_CARD");
  });

  it("uses the shared card when a stale local mirror has the same short id", async () => {
    await seed([{ id: "MARKER_GENERATED", short_id: "HU-7", external_ref: "MARKER_LOCAL_REF", status: "running" }]);
    const deps = shared(async () => [{ short_id: "HU-7", ref: "MARKER_SHARED_REF", status: "done" }]);
    const cards = await listBoardCards(dir, deps);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "HU-7", name: "HU-7", status: "done" });
    expect(cards[0].refs).toHaveLength(3);
    expect(cards[0].refs).toEqual(expect.arrayContaining(["MARKER_SHARED_REF", "MARKER_LOCAL_REF", "MARKER_GENERATED"]));
    expect(cards[0].refs).not.toContain("HU-7");
  });

  it("keeps local identifiers when the shared card is running and its local mirror is done", async () => {
    await seed([{ id: "MARKER_GENERATED", short_id: "HU-7", external_ref: "MARKER_TRACKER", status: "done" }]);
    const deps = shared(async () => [{ short_id: "HU-7", status: "running" }]);
    const cards = await listBoardCards(dir, deps);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: "HU-7", name: "HU-7", status: "running" });
    expect(cards[0].refs).toHaveLength(2);
    expect(cards[0].refs).toEqual(expect.arrayContaining(["MARKER_TRACKER", "MARKER_GENERATED"]));
    expect(cards[0].refs).not.toContain("HU-7");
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
