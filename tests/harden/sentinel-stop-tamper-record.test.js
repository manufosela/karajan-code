// HU-5539: when the Stop hook lets a tampered turn end (stop_hook_active), the
// release is still recorded: tamper_blocks keeps counting how long the
// supervisor went unrestored.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";
import { declareTestIdentity } from "./_test-identity.js";

pinSentinelLanguage("es");

let dir, fakeBin, idEnv;
const hostEnv = () => Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key !== "KJ_POLICY_ROLE" && key !== "KJ_SENTINEL_OFF"),
);
const fakeTamperedKj = () => fs.writeFileSync(
  path.join(fakeBin, "kj"),
  `#!/bin/sh\nif [ "$1 $2" = "sentinel verify" ]; then echo '{"ok":false,"mismatched":["stop.mjs"]}'; exit 1; fi\nexit 0\n`,
  { mode: 0o755 },
);
const stop = (stopHookActive) => spawnSync("node", [path.join(dir, ".karajan", "harness", "stop.mjs")], {
  input: JSON.stringify({ session_id: "s1", cwd: dir, stop_hook_active: stopHookActive }),
  encoding: "utf8",
  cwd: dir,
  env: { ...hostEnv(), ...idEnv, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
});
const tamperBlocks = () => JSON.parse(
  fs.readFileSync(path.join(dir, ".karajan", "harness", "sentinel-state.json"), "utf8"),
).tamper_blocks;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-stop-tamper-record-"));
  fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-fake-bin-"));
  execSync(
    "git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/KJC-TSK-0001-demo",
    { cwd: dir },
  );
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fakeBin, { recursive: true, force: true });
});

describe("Stop hook tamper record (HU-5539)", () => {
  it("counts the released stop in tamper_blocks", () => {
    fakeTamperedKj();
    expect(stop(false).status).toBe(2);
    expect(tamperBlocks()).toBe(1);
    expect(stop(true).status).toBe(0);
    expect(tamperBlocks()).toBe(2);
  });
});
