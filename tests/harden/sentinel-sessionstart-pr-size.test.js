// HU-5590: after a compaction, rule 6 gives back the size budget as kj pr-size
// judges it: code and tests apart, each with its own limit.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, execSync } from "node:child_process";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";

let dir, hook, fakeBin;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sessionstart-size-"));
  fakeBin = path.join(dir, "fakebin");
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(path.join(fakeBin, "kj"), "#!/bin/sh\n", { mode: 0o755 });
  execSync("git init -q -b feat/x && git commit -q --allow-empty -m init", { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  hook = path.join(dir, ".karajan", "harness", "sessionstart.mjs");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("SessionStart hook × PR size", () => {
  it("rule 6 names the code limit and the tests limit apart", () => {
    const r = spawnSync("node", [hook], { input: JSON.stringify({ session_id: "s1", hook_event_name: "SessionStart", source: "compact" }), encoding: "utf8", cwd: dir, env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` } });
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    expect(ctx).toMatch(/6\. PR atómica[^\n]*150 líneas netas de código, 200 como máximo, y los tests aparte, hasta 400/);
  });
});
