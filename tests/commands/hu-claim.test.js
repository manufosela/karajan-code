// KJC-TSK-1047 (TEAM-A): in a team on one repo, starting a card reserves it, so
// two people never work the same card without knowing. Releasing it is explicit.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { huCommand } from "../../src/commands/hu.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu-claim-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

const hu = (action, args, { who, flags = {} } = {}) => huCommand({ config: { projectDir: dir }, action, args, flags: { json: true, ac: ["it works"], ...flags }, deps: { who } });
const card = async () => (await hu("list", [])).find((h) => h.short_id === "TK-1");

// KJC-TSK-1372 (#2853): kj hu start on the local board finds the card, opens its lane and claims it.
describe("kj hu start on the local board", () => {
  beforeEach(async () => { await hu("add", ["Shared work"], { flags: { id: "TK-1" } }); });
  const start = (args, who, worktree) => huCommand({ config: { projectDir: dir }, action: "start", args, flags: { json: true }, deps: { who, worktree, lanes: async () => [] } });
  const lane = async ({ args }) => ({ path: `/lanes/${args[0]}`, branch: `feat/${args[0]}` });

  it("opens the lane named after the card and leaves the card running, held by who started it", async () => {
    const r = await start(["TK-1"], "ana", lane);
    expect(r).toMatchObject({ id: "TK-1", branch: "feat/TK-1-shared-work" });
    expect(await card()).toMatchObject({ status: "running", claimed_by: "ana" });
  });

  it("a card held by someone else, or no card at all, opens no lane", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    const opened = [];
    const spy = async (o) => { opened.push(o.args[0]); return lane(o); };
    await expect(start(["TK-1"], "luis", spy)).rejects.toThrow(/held by ana/);
    await expect(start(["T-9"], "luis", spy)).rejects.toThrow(/T-9 not found/);
    expect(opened).toEqual([]);
  });

  // HU-5583: with --json, stdout is one JSON document, for a new lane or a reused one.
  it("with --json prints one JSON document, and the lane's progress goes to stderr", async () => {
    const opened = [];
    const spy = async (o) => { opened.push(o.flags); return lane(o); };
    await start(["TK-1"], "ana", spy);
    expect(opened).toEqual([{ progressOnStderr: true }]);
    const reused = { slug: "TK-1-old", branch: "feat/TK-1-old", path: "/lanes/TK-1-old" };
    console.log.mockClear();
    await huCommand({ config: { projectDir: dir }, action: "start", args: ["TK-1"], flags: { json: true }, deps: { who: "ana", lanes: async () => [reused] } });
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(console.log.mock.calls[0][0])).toMatchObject({ id: "TK-1", branch: "feat/TK-1-old", lane: "/lanes/TK-1-old", reused: true });
  });
});

describe("kj hu move reserves the card", () => {
  beforeEach(async () => { await hu("add", ["Shared work"], { flags: { id: "TK-1" } }); });

  it("moving to running records who and since when", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    expect(await card()).toMatchObject({ status: "running", claimed_by: "ana" });
    expect(Date.parse((await card()).claimed_at)).not.toBeNaN();
  });

  it("someone else cannot move a running card reserved by another person, and is told who and since when", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    await expect(hu("move", ["TK-1", "done"], { who: "luis" })).rejects.toThrow(/TK-1 is reserved by ana since .*--release/);
    expect(await card()).toMatchObject({ status: "running", claimed_by: "ana" });
  });

  it("a caller kj cannot identify is not the one who reserved it, and starting a card unidentified says it is not reserved", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    await expect(hu("move", ["TK-1", "done"], { who: null })).rejects.toThrow(/reserved by ana/);
    await hu("move", ["TK-1", "pending"], { who: "ana" });
    await hu("move", ["TK-1", "running"], { who: null });
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/TK-1 is not reserved.*kj identity set/));
    expect(await card()).toMatchObject({ status: "running", claimed_by: null });
  });

  it("--release is the explicit act: the card moves and the reservation passes to who releases it", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    await hu("move", ["TK-1", "running"], { who: "luis", flags: { release: true } });
    expect(await card()).toMatchObject({ status: "running", claimed_by: "luis" });
  });

  it("a running card started without an identity is reserved once kj knows who moves it again", async () => {
    await hu("move", ["TK-1", "running"], { who: null });
    await hu("move", ["TK-1", "running"], { who: "ana" });
    expect(await card()).toMatchObject({ status: "running", claimed_by: "ana" });
  });

  it("releasing it to another status leaves on record who released it", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    await hu("move", ["TK-1", "done"], { who: "luis", flags: { release: true } });
    expect(await card()).toMatchObject({ status: "done", claimed_by: "luis" });
  });

  it("the same person moves it freely, and once out of running anyone can take it", async () => {
    await hu("move", ["TK-1", "running"], { who: "ana" });
    await hu("move", ["TK-1", "pending"], { who: "ana" });
    await hu("move", ["TK-1", "running"], { who: "luis" });
    expect(await card()).toMatchObject({ status: "running", claimed_by: "luis" });
  });
});
