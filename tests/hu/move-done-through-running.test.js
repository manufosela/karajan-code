// KJC-TSK-1886 (ADR 0073): a pending card closed with kj hu move done passes through running first.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { huCommand } from "../../src/commands/hu.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-done-running-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
const hu = (action, args, deps) => huCommand({ config: { projectDir: dir }, action, args, flags: { json: true, ac: ["it works"] }, deps });
const traced = () => fs.readFileSync(path.join(dir, ".karajan/traces/cards.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((t) => t.action === "move").map((t) => t.status);

describe("kj hu move done on a pending card", () => {
  const local = { boardConfig: async () => ({ backend: "local" }), who: "me", skills: async () => ({ skills: [] }) };

  it("on the local board it is running, reserved, before it is done, and the trace says so", async () => {
    await hu("add", ["Login"], local);
    expect(await hu("move", ["HU-0001", "done"], local)).toMatchObject({ status: "done" });
    expect(traced()).toEqual(["running", "done"]);
  });

  it("a running card, or a move to another status, adds no step", async () => {
    await hu("add", ["Login"], local);
    await hu("add", ["Logout"], local);
    await hu("move", ["HU-0001", "running"], local);
    await hu("move", ["HU-0001", "done"], local);
    await hu("move", ["HU-0002", "skipped"], local);
    expect(traced()).toEqual(["running", "done", "skipped"]);
  });

  it("on the shared board the card is claimed and moved to running, then to done", async () => {
    const calls = [];
    const shared = {
      boardConfig: async () => ({ backend: "github", repo: "acme/app" }), who: "me", writeMirror: async () => {},
      listTeamHus: async () => [{ short_id: "HU-7", number: 7, title: "Login", status: "pending", claimed_by: null, ref: null }],
      claimTeamHu: async () => { calls.push("claim"); }, assertNotHeld: async () => {},
      setTeamStatus: async ({ status }) => { calls.push(status); },
    };
    expect(await hu("move", ["HU-7", "done"], shared)).toMatchObject({ id: "HU-7", status: "done" });
    expect(calls).toEqual(["claim", "running", "done"]);
    // Codex on #5435: the other id form the board accepts (#7) takes the same step.
    calls.length = 0;
    expect(await hu("move", ["#7", "done"], shared)).toMatchObject({ id: "HU-7", status: "done" });
    expect(calls).toEqual(["claim", "running", "done"]);
  });

  // Codex on #5435: the step follows the board the final move goes to; a move it refuses writes nothing.
  it("with the shared board on, a local card named by its canonical id is refused untouched", async () => {
    await hu("add", ["Login"], local);
    const { listPlans, loadPlan } = await import("../../src/plan/plan-store.js");
    const [meta] = await listPlans(dir);
    const canonical = (await loadPlan(dir, meta.planId)).hus[0].id;
    const shared = { ...local, boardConfig: async () => ({ backend: "github", repo: "acme/app" }), listTeamHus: async () => [], writeMirror: async () => {} };
    await expect(hu("move", [canonical, "done"], shared)).rejects.toThrow(/not a shared-board HU/);
    expect((await loadPlan(dir, meta.planId)).hus[0].status).toBe("pending");
  });
});
