// HU-5540: a wiring kj itself left under a matcher listed in the expected entry's
// `replaces` is outdated (run `kj harden`), not tampered — and Stop does not block for it.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { guardCommand, installHarnessHooks, wiringState } from "../../src/harden/harness-hooks.js";
import { GOVERNING_WIRING, installSentinelHooks, verifySentinelScripts } from "../../src/harden/sentinel-hooks.js";

const quiet = { info: () => {}, warn: () => {} };
const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const STOP_SCRIPT = fileURLToPath(new URL("../../src/harden/sentinel/stop.mjs", import.meta.url));
const replacedEntry = GOVERNING_WIRING.find((e) => Array.isArray(e.replaces) && e.replaces.length > 0);
const replacedGuard = `${replacedEntry.event} → ${replacedEntry.script.replace(/\.mjs$/, "")}`;

describe("sentinel verify distinguishes outdated replaced matchers from tampering (HU-5540)", () => {
  let treeKjBin, dir, home, settingsPath;

  const hookEnv = () => {
    const env = { ...process.env, PATH: `${treeKjBin}${path.delimiter}${process.env.PATH}`, KARAJAN_HOME: home, KJ_HOME: home, CLAUDE_PROJECT_DIR: dir, KJ_NO_UPDATE_CHECK: "1" };
    delete env.KJ_SENTINEL_OFF;
    return env;
  };
  const rewrite = (fn) => {
    const cfg = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    fn(cfg.hooks);
    fs.writeFileSync(settingsPath, JSON.stringify(cfg));
  };
  const rewriteReplaced = (fn) => rewrite((hooks) => {
    const list = hooks[replacedEntry.event];
    const idx = list.findIndex((e) => e?.matcher === replacedEntry.matcher);
    fn(list, idx);
  });
  const runVerify = (args = []) => spawnSync(process.execPath, [KJ_BIN, "sentinel", "verify", ...args], { cwd: dir, encoding: "utf8", env: hookEnv() });
  const runStop = () => spawnSync(process.execPath, [STOP_SCRIPT], { cwd: dir, input: JSON.stringify({ session_id: "s1", cwd: dir }), encoding: "utf8", env: hookEnv() });

  beforeAll(() => {
    treeKjBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5540-bin-"));
    fs.writeFileSync(path.join(treeKjBin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
  });
  afterAll(() => fs.rmSync(treeKjBin, { recursive: true, force: true }));

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5540-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5540-home-"));
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    installHarnessHooks({ projectDir: dir, logger: quiet });
    installSentinelHooks({ projectDir: dir, logger: quiet });
    settingsPath = path.join(dir, ".claude", "settings.local.json");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reports a guard wired only under a matcher listed in replaces as outdated (run kj harden), not tampered", () => {
    rewriteReplaced((list, idx) => { list[idx].matcher = replacedEntry.replaces[0]; });
    const res = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(res.ok).toBe(true);
    expect(res.mismatched).toEqual([]);
    expect(res.outdated).toContain(replacedGuard);

    const jsonCli = runVerify(["--json"]);
    expect(jsonCli.status).toBe(0);
    expect(JSON.parse(jsonCli.stdout)).toMatchObject({ ok: true, mismatched: [], outdated: [replacedGuard] });

    const textCli = runVerify();
    expect(textCli.status).toBe(0);
    expect(textCli.stdout).toContain(replacedGuard);
    expect(textCli.stdout).toMatch(/outdated|desfas|desactualiz/i);
    expect(textCli.stdout).toMatch(/kj harden/i);
    expect(textCli.stdout).not.toMatch(/modificados fuera de kj harden|tamper|scripts intactos/i);
  });

  it("does not block the Stop hook when a guard is wired under a matcher listed in replaces", () => {
    rewriteReplaced((list, idx) => { list[idx].matcher = replacedEntry.replaces[0]; });
    const stop = runStop();
    expect(stop.status).toBe(0);
    expect(stop.stderr).not.toMatch(/modificados fuera de kj harden|tamper/i);
  });

  it("still reports as tampered when the guard is wired with no matcher at all or omitted", () => {
    rewriteReplaced((list, idx) => { delete list[idx].matcher; });
    const noMatcher = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(noMatcher.ok).toBe(false);
    expect(noMatcher.mismatched).toContain(replacedGuard);
    expect(runVerify().status).toBe(1);
    expect(runStop().status).toBe(2);

    rewrite((hooks) => {
      hooks[replacedEntry.event] = hooks[replacedEntry.event].filter((e) => e?.matcher !== undefined);
    });
    const removed = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(removed.ok).toBe(false);
    expect(removed.mismatched).toContain(replacedGuard);
    expect(runVerify().status).toBe(1);
    expect(runStop().status).toBe(2);
  });

  it("still reports as tampered when wired under a matcher not listed in replaces", () => {
    rewriteReplaced((list, idx) => { list[idx].matcher = "mcp__.*__MARKER_UNLISTED_MATCHER"; });
    const res = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(res.ok).toBe(false);
    expect(res.mismatched).toContain(replacedGuard);
    const cli = runVerify();
    expect(cli.status).toBe(1);
    expect(cli.stdout).toMatch(/modificados fuera de kj harden|tamper/i);
    expect(runStop().status).toBe(2);
  });

  it("honors any entry's replaces list dynamically in wiringState and requires the guard's own command", () => {
    const entries = [{ event: "PostToolUse", matcher: "MARKER_NEW", script: "posttooluse.mjs", replaces: ["MARKER_OLD_A", "MARKER_OLD_B"] }];
    const cmd = guardCommand("posttooluse", { viaKj: false });

    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PostToolUse: [{ matcher: "MARKER_OLD_B", hooks: [{ type: "command", command: cmd }] }] } }));
    expect(wiringState({ projectDir: dir, entries })).toMatchObject({ missing: [], outdated: ["PostToolUse → posttooluse"] });

    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PostToolUse: [{ matcher: "MARKER_OLD_B", hooks: [{ type: "command", command: "true" }] }] } }));
    expect(wiringState({ projectDir: dir, entries })).toMatchObject({ missing: ["PostToolUse → posttooluse"], outdated: [] });

    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PostToolUse: [{ matcher: "MARKER_OTHER", hooks: [{ type: "command", command: cmd }] }] } }));
    expect(wiringState({ projectDir: dir, entries })).toMatchObject({ missing: ["PostToolUse → posttooluse"], outdated: [] });
  });

  it("tampering still wins when another guard is tampered alongside an outdated matcher", () => {
    rewriteReplaced((list, idx) => { list[idx].matcher = replacedEntry.replaces[0]; });
    rewrite((hooks) => { hooks.Stop[0].hooks[0].command = "true"; });
    const res = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(res.ok).toBe(false);
    expect(res.mismatched).toEqual(["Stop → stop"]);
    expect(res.outdated).toContain(replacedGuard);
    expect(runStop().status).toBe(2);
  });
});
