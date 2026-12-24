import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { taskTypeOf } from "../../src/hu/card-task-type.js";
import { savePlan } from "../../src/plan/plan-store.js";

describe("taskTypeOf", () => {
  let dir, plansDir, previousPlans;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-task-type-project-"));
    plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-task-type-plans-"));
    previousPlans = process.env.KJ_PLANS_DIR;
    process.env.KJ_PLANS_DIR = plansDir;
  });

  afterEach(() => {
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR;
    else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(plansDir, { recursive: true, force: true });
  });

  it("finds the task type by short ID or internal ID across local plans", async () => {
    await savePlan(dir, { planId: "plan-other", version: 2, hus: [{ id: "hu_other", short_id: "HU-1", task_type: "sw" }] });
    await savePlan(dir, { planId: "plan-target", version: 2, hus: [{ id: "hu_6014", short_id: "HU-6014", task_type: "add-tests" }] });
    expect(await taskTypeOf(dir, "HU-6014")).toBe("add-tests");
    expect(await taskTypeOf(dir, "hu_6014")).toBe("add-tests");
    expect(await taskTypeOf(dir, "HU-1")).toBe("sw");
  });

  it("returns null when the card or its task type is absent", async () => {
    await savePlan(dir, { planId: "plan-missing-type", version: 2, hus: [{ id: "hu_missing", short_id: "HU-2" }] });
    expect(await taskTypeOf(dir, "HU-2")).toBeNull();
    expect(await taskTypeOf(dir, "HU-unknown")).toBeNull();
  });

  it("returns null when the project has no local plans", async () => {
    expect(await taskTypeOf(dir, "HU-6014")).toBeNull();
  });

  it("warns once and treats an unknown shared type as absent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const manager = { isId: () => true, list: async () => [{ short_id: "HU-73", task_type: "Bug" }] };
      const deps = { boardConfig: async () => ({ backend: "github", repo: "acme/app" }), manager, pinGhIdentity: () => {} };
      expect(await taskTypeOf(dir, "HU-73", deps)).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const message = warn.mock.calls[0].join(" ");
      expect(message).toContain("HU-73");
      expect(message).toContain("Bug");
      for (const type of ["sw", "infra", "doc", "add-tests", "refactor"]) expect(message).toContain(type);
    } finally { warn.mockRestore(); }
  });
});
