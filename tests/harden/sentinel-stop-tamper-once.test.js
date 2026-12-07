// HU-5539: the Stop hook holds the turn once for tampered supervisor scripts
// (which the agent cannot fix), then exits 0 with the same notice as the turn's
// last line for the person when Claude Code calls it again with stop_hook_active: true.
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
const setTampered = (mismatched) => {
  const payload = JSON.stringify({ ok: false, mismatched });
  fs.writeFileSync(
    path.join(fakeBin, "kj"),
    `#!/bin/sh\nif [ "$1 $2" = "sentinel verify" ]; then echo '${payload}'; exit 1; fi\nexit 0\n`,
    { mode: 0o755 },
  );
};
const runHook = (name, payload) => spawnSync("node", [path.join(dir, ".karajan", "harness", name)], {
  input: JSON.stringify({ session_id: "s1", cwd: dir, ...payload }),
  encoding: "utf8",
  cwd: dir,
  env: { ...hostEnv(), ...idEnv, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
});
const systemMessageOf = (stdout) => {
  const last = String(stdout ?? "").trim().split("\n").at(-1);
  if (!last) return null;
  try { return JSON.parse(last).systemMessage ?? null; } catch { return null; }
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-stop-tamper-once-"));
  fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-fake-bin-"));
  execSync(
    "git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/KJC-TSK-0001-demo",
    { cwd: dir },
  );
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  setTampered(["Stop → stop"]);
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fakeBin, { recursive: true, force: true });
});

describe("Stop hook with tampered supervisor scripts (HU-5539)", () => {
  it("blocks the first stop, then exits 0 with the same notice as systemMessage when stop_hook_active is true", () => {
    const first = runHook("stop.mjs", { stop_hook_active: false });
    expect(first.status).toBe(2);
    expect(first.stderr).toMatch(/Stop → stop/);
    expect(first.stderr).toMatch(/kj harden/);

    const second = runHook("stop.mjs", { stop_hook_active: true });
    expect(second.status).toBe(0);
    expect(systemMessageOf(second.stdout)).toBe(first.stderr.trim());
    expect(second.stderr.trim()).toBe("");

    const nextTurn = runHook("stop.mjs", { stop_hook_active: false });
    expect(nextTurn.status).toBe(2);
    expect(nextTurn.stderr.trim()).toBe(first.stderr.trim());
  });

  it("blocks when stop_hook_active is omitted and preserves all mismatched names in the follow-up notice", () => {
    setTampered(["posttooluse.mjs", "stop.mjs"]);
    const first = runHook("stop.mjs", {});
    expect(first.status).toBe(2);
    expect(first.stderr).toContain("posttooluse.mjs, stop.mjs");

    const second = runHook("stop.mjs", { stop_hook_active: true });
    expect(second.status).toBe(0);
    expect(systemMessageOf(second.stdout)).toBe(first.stderr.trim());
    expect(systemMessageOf(second.stdout)).toContain("posttooluse.mjs, stop.mjs");
  });

  it("keeps tool use governed by the other guards even after stop lets the turn end", () => {
    const first = runHook("stop.mjs", { stop_hook_active: false });
    expect(first.status).toBe(2);
    const second = runHook("stop.mjs", { stop_hook_active: true });
    expect(second.status).toBe(0);

    const editSupervisor = runHook("pretooluse-sentinel.mjs", {
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, ".karajan", "harness", "stop.mjs") },
    });
    expect(editSupervisor.status).toBe(2);
    expect(editSupervisor.stderr).toMatch(/humano|sentinel|supervisor/i);

    execSync("git checkout -q main", { cwd: dir });
    const editOnMain = runHook("pretooluse-sentinel.mjs", {
      tool_name: "Edit",
      tool_input: { file_path: path.join(dir, "src", "a.js") },
    });
    expect(editOnMain.status).toBe(2);
    expect(editOnMain.stderr).toMatch(/main|rama base|base branch/i);

    const existing = path.join(dir, "existing.txt");
    fs.writeFileSync(existing, "MARKER_EXISTING_HU5539\n");
    const overwrite = runHook("pretooluse.mjs", {
      tool_name: "Write",
      tool_input: { file_path: existing, content: "MARKER_OVERWRITE_HU5539\n" },
    });
    expect(overwrite.status).toBe(2);
    expect(overwrite.stderr).toMatch(/existing/i);
  });
});
