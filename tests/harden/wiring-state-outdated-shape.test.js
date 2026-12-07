// HU-5540: `outdated` is always a list in wiringState, verify only reports it when there is one, and its text says it whatever the files say.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { installHarnessHooks, wiringState } from "../../src/harden/harness-hooks.js";
import { GOVERNING_WIRING, installSentinelHooks, verifyReportLines, verifySentinelScripts } from "../../src/harden/sentinel-hooks.js";

const quiet = { info: () => {}, warn: () => {} };

describe("the shape of the outdated wiring (HU-5540)", () => {
  let dir;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5540-shape-")));
    execFileSync("git", ["init", "-q", dir]);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("a project with no readable hooks has nothing outdated, only missing", () => {
    const state = wiringState({ projectDir: dir, entries: GOVERNING_WIRING, mainOf: () => null });
    expect(state.outdated).toEqual([]);
    expect(state.missing).toHaveLength(1);
  });

  it("a freshly hardened project reports no outdated wiring at all", () => {
    installHarnessHooks({ projectDir: dir, logger: quiet });
    installSentinelHooks({ projectDir: dir, logger: quiet });
    expect(wiringState({ projectDir: dir, entries: GOVERNING_WIRING }).outdated).toEqual([]);
    const res = verifySentinelScripts({ projectDir: dir, gitShowFn: () => "{}" });
    expect(res).toMatchObject({ ok: true, mismatched: [] });
    expect(res).not.toHaveProperty("outdated");
    expect(verifyReportLines(res)).toEqual(["sentinel verify: scripts intactos"]);
  });

  it("says the outdated wiring on its own line when the files report drift too", () => {
    const lines = verifyReportLines({ ok: true, mismatched: [], drift: ["stop.mjs"], reason: "sellado", outdated: ["PreToolUse → pretooluse"] });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("con desfase (stop.mjs)");
    expect(lines[1]).toMatch(/cableado desfasado \(PreToolUse → pretooluse\).*kj harden/);
  });
});
