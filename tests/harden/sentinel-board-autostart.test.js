// KJC-TSK-1867 (the maintainer, 2026-12-04): a teammate only shows in kj stage while their board runs, and
// nobody remembers kj board start. The SessionStart hook starts it in the background, never waiting for it
// and never failing the session; KJ_BOARD_AUTOSTART=off keeps it out. kj board start decides the rest
// (a board already running, hu_board.enabled false), as it does today.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";

let dir, hook, fakeBin, calls;
const run = (env = {}) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ session_id: "s1", hook_event_name: "SessionStart", source: "startup" }), encoding: "utf8", cwd: dir, env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, KJ_FAKE_CALLS: calls, ...env } });
const startsSeen = async () => {
  for (let i = 0; i < 30; i += 1) {
    if (fs.existsSync(calls) && fs.readFileSync(calls, "utf8").includes("board start")) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-autostart-"));
  fakeBin = path.join(dir, "fakebin");
  calls = path.join(dir, "calls.txt");
  fs.mkdirSync(fakeBin);
  // A fake kj at the front of PATH that writes down every call; the suite never depends on the linked kj.
  fs.writeFileSync(path.join(fakeBin, "kj"), '#!/bin/sh\necho "$*" >> "$KJ_FAKE_CALLS"\n', { mode: 0o755 });
  execSync("git init -q -b feat/KJC-TSK-0001-x && git commit -q --allow-empty -m init", { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  hook = path.join(dir, ".karajan", "harness", "sessionstart.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the board starts with the session", () => {
  it("starts kj board in the background when a session starts, and the session goes on", async () => {
    expect(run().status).toBe(0);
    expect(await startsSeen()).toBe(true);
  });

  it("starts nothing with KJ_BOARD_AUTOSTART=off", async () => {
    expect(run({ KJ_BOARD_AUTOSTART: "off" }).status).toBe(0);
    expect(await startsSeen()).toBe(false);
  });

  it("never fails the session when kj is not there", () => {
    expect(run({ PATH: "/nonexistent" }).status).toBe(0);
  });
});
