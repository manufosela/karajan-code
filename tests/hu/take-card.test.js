// KJC-TSK-1880 (ADR 0073): a card kj takes is in progress, on every board, or kj stops.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { huCommand } from "../../src/commands/hu.js";
import { takeAction } from "../../src/hu/take-card.js";

const card = (over = {}) => ({ id: "HU-7", title: "Login", status: "pending", claimed_by: null, external_ref: null, ...over });
function harness(found, who = "me") {
  const moves = [];
  const run = (opts = {}) => takeAction({ ref: "HU-7", findCard: async () => found, move: async () => moves.push("running"), who, emit: (o) => o, ...opts });
  return { moves, run };
}

describe("takeAction", () => {
  it("moves a pending card to running, and leaves one I already run as it is", async () => {
    const pending = harness(card());
    expect(await pending.run()).toMatchObject({ id: "HU-7", status: "running", taken: true });
    expect(pending.moves).toEqual(["running"]);
    const mine = harness(card({ status: "running", claimed_by: "me" }));
    expect(await mine.run()).toMatchObject({ id: "HU-7", status: "running", taken: false });
    expect(mine.moves).toEqual([]);
  });

  it("refuses a missing, closed or someone else's card, before moving anything", async () => {
    await expect(harness(null).run()).rejects.toThrow(/HU-7 not found/);
    for (const status of ["done", "skipped"]) {
      const closed = harness(card({ status }));
      await expect(closed.run()).rejects.toThrow(new RegExp(`HU-7 is ${status}.*kj hu move HU-7 pending`));
      expect(closed.moves).toEqual([]);
    }
    const held = harness(card({ status: "running", claimed_by: "ana" }));
    await expect(held.run()).rejects.toThrow(/held by ana.*--release/);
    expect(held.moves).toEqual([]);
  });

  it("a board that does not answer stops it with the order to reconnect that board", async () => {
    const offline = () => { const e = new Error("dial tcp: no such host"); e.name = "BoardOfflineError"; throw e; };
    await expect(harness(card()).run({ move: offline, service: "GitHub" })).rejects.toThrow(/GitHub did not answer.*reconnect it.*HU-7 was not taken/);
    await expect(harness(card()).run({ findCard: offline, service: "GitHub" })).rejects.toThrow(/reconnect it/);
  });

  it("names the replica to move to In Progress through its board's MCP", async () => {
    const r = await harness(card({ external_ref: "KJC-TSK-9" })).run({ replicaBoard: "Planning Game" });
    expect(r.replica).toMatch(/move KJC-TSK-9 to In Progress in Planning Game.*MCP.*reconnect/);
    expect((await harness(card()).run()).replica).toBeNull();
  });
});

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-take-card-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
const hu = (action, args, deps) => huCommand({ config: { projectDir: dir }, action, args, flags: { json: true }, deps });

describe("kj hu take", () => {
  it("on the local board the card ends running, reserved, with its trace", async () => {
    const local = { boardConfig: async () => ({ backend: "local" }), who: "me", skills: async () => ({ skills: [] }) };
    await hu("add", ["Login"], local);
    console.log.mockClear();
    expect(await hu("take", ["HU-0001"], local)).toMatchObject({ id: "HU-0001", status: "running", taken: true });
    expect(console.log.mock.calls.map(([m]) => JSON.parse(m))).toEqual([expect.objectContaining({ id: "HU-0001", taken: true })]);
    await expect(hu("take", ["HU-0001"], { ...local, who: "ana" })).rejects.toThrow(/held by me/);
    expect(fs.readFileSync(path.join(dir, ".karajan/traces/cards.jsonl"), "utf8")).toMatch(/"action":"move","id":"HU-0001","status":"running"/);
  });

  it("on a shared board that does not answer the move is not queued: kj asks to reconnect", async () => {
    const offline = async () => { const e = new Error("dial tcp: no such host"); e.name = "BoardOfflineError"; throw e; };
    const shared = {
      boardConfig: async () => ({ backend: "github", repo: "acme/app" }), who: "me", writeMirror: async () => {},
      listTeamHus: async () => [{ short_id: "HU-7", number: 7, title: "Login", status: "pending", claimed_by: null, ref: null }],
      claimTeamHu: offline, setTeamStatus: offline, assertNotHeld: offline,
    };
    await expect(hu("take", ["HU-7"], shared)).rejects.toThrow(/GitHub did not answer.*reconnect it/);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringMatching(/queued/));
  });

  // KJC-BUG-0392: a zero-padded id is a local HU from before the shared board; take finds it there.
  it("with the shared board on, a legacy local HU is taken on the local board", async () => {
    const local = { boardConfig: async () => ({ backend: "local" }), who: "me", skills: async () => ({ skills: [] }) };
    await hu("add", ["Login"], local);
    const shared = { ...local, boardConfig: async () => ({ backend: "github", repo: "acme/app" }), listTeamHus: async () => [], writeMirror: async () => {} };
    expect(await hu("take", ["HU-0001"], shared)).toMatchObject({ id: "HU-0001", status: "running", taken: true });
  });
});
