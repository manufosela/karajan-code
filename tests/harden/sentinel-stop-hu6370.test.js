import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { savePlan } from "../../src/plan/plan-store.js";

const kj = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
let dir, bin, statePath, env;
const state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
const stop = () => spawnSync("node", [path.join(dir, ".karajan/harness/stop.mjs")], { cwd: dir, env, input: JSON.stringify({ session_id: "s1", cwd: dir }), encoding: "utf8" });
const seed = (...cards) => fs.writeFileSync(statePath, JSON.stringify({ sessions: { s1: { edited_sources: [], edited_tests: [], errors: [], blocks: 0, pending_moves: cards.map((card, i) => ({ card, pr: 70 + i })) } } }));
const gh = (offline = false) => fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh
if [ "$1" = issue ]; then
  ${offline ? "exit 1" : `if [ "$3" = 7 ]; then echo '{"url":"https://github.com/example/repo/pull/7","state":"MERGED","labels":[],"assignees":[]}'; else echo '{"url":"https://github.com/example/repo/issues/8","state":"OPEN","labels":[{"name":"kj:hu"}],"assignees":[]}'; fi`}
elif [ "$1" = pr ] && [ "$2" = list ]; then echo '[]';
else exit 1; fi
`, { mode: 0o755 });
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-stop-hu6370-"))); bin = path.join(dir, "bin"); fs.mkdirSync(bin);
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.test", ...args]);
  git("init", "-q", "-b", "main"); git("commit", "--allow-empty", "-qm", "base"); git("checkout", "-qb", "feat/HU-7-words");
  installSentinelHooks({ projectDir: dir, logger: { info() {}, warn() {}, error() {} } });
  placeGuardCopies(dir);
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${kj}" "$@"\n`, { mode: 0o755 });
  env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_PROJECT_DIR: dir, KJ_PLANS_DIR: path.join(dir, "plans") };
  statePath = path.join(dir, ".karajan/harness/sentinel-state.json"); gh();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
describe("HU-6370 Stop gate", () => {
  it("keeps holding a local card whose number is also a pull request", async () => {
    const previous = process.env.KJ_PLANS_DIR;
    process.env.KJ_PLANS_DIR = env.KJ_PLANS_DIR;
    try { await savePlan(dir, { planId: "MARKER_PLAN", version: 2, hus: [{ id: "HU-7", status: "running" }] }); }
    finally { if (previous === undefined) delete process.env.KJ_PLANS_DIR; else process.env.KJ_PLANS_DIR = previous; }
    seed("HU-7"); const result = stop();
    expect(result.status).toBe(2); expect(result.stderr).toMatch(/HU-7/); expect(state().sessions.s1.pending_moves.map((p) => p.card)).toEqual(["HU-7"]);
  });
  it("ends the turn, explains the pull request and removes its pending move", () => {
    seed("HU-7"); const result = stop();
    expect(result.status).toBe(0); expect(result.stdout + result.stderr).toMatch(/HU-7/i); expect(result.stdout + result.stderr).toMatch(/pull request/i);
    expect(state().sessions.s1.pending_moves ?? []).toEqual([]);
    expect(stop().status).toBe(0);
  });
  it("keeps holding for a real card alongside the pull request", () => {
    seed("HU-7", "HU-8"); const result = stop();
    expect(result.status).toBe(2); expect(result.stderr).toMatch(/HU-8/); expect(state().sessions.s1.pending_moves.map((p) => p.card)).toEqual(["HU-8"]);
  });
  it("keeps holding and preserves the pending when GitHub cannot answer", () => {
    gh(true); seed("HU-7"); const result = stop();
    expect(result.status).toBe(2); expect(result.stderr).toMatch(/HU-7/); expect(state().sessions.s1.pending_moves.map((p) => p.card)).toEqual(["HU-7"]);
  });
});
