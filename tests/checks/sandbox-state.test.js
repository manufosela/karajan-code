// HU-5234 (ADR 0014, 0015, 0071): kj says what the Sentinel cannot see when the host sandbox is off.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSandboxStateCheck, SANDBOX_OFF } from "../../src/checks/sandbox-state.js";
import { runChecks } from "../../src/checks/runner.js";

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sandbox-state-"));
  fs.mkdirSync(path.join(dir, ".claude"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const settings = (body) => fs.writeFileSync(path.join(dir, ".claude", "settings.local.json"), typeof body === "string" ? body : JSON.stringify(body));
const deps = (over = {}) => ({ detectHost: () => "claude", sentinelWired: () => true, probe: () => ({ ok: true }), ...over });
const detect = (over) => createSandboxStateCheck({ projectDir: dir, deps: deps(over) }).detect();
// Plain kj doctor prints only the detail of an ok check: the remedy has to be in it.
const offWith = (fix) => ({ ok: true, severity: "info", detail: `${SANDBOX_OFF}; turn it on: ${fix}`, fix });

describe("kj doctor: Host sandbox", () => {
  it("says the exact limit, and what still holds", () => {
    expect(SANDBOX_OFF).toBe("off: the Sentinel reads the text of a Bash command, not what a script does, so nothing stops a script from writing in another lane; the commit and push hooks, CI, the seal and the verdicts still hold");
  });

  it("on and not bypassable: ok, without probing or a fix", async () => {
    settings({ sandbox: { enabled: true, allowUnsandboxedCommands: false } });
    const probe = vi.fn();
    const res = await detect({ probe });
    expect(res).toMatchObject({ ok: true, severity: "info" });
    expect([res.detail, res.fix]).toEqual(["on: it also limits what a script writes", undefined]);
    expect(probe).not.toHaveBeenCalled();
  });

  it.each([
    ["no settings", null],
    ["bypassable", { sandbox: { enabled: true } }],
    ["disabled", { sandbox: { enabled: false, allowUnsandboxedCommands: false } }],
    ["invalid JSON", "{ not json"],
    ["a malformed denyWrite", { sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: "x" } } }],
  ])("%s: off, with kj harden --sandbox where it can start", async (_name, body) => {
    if (body) settings(body);
    expect(await detect()).toEqual(offWith("kj harden --sandbox"));
  });

  it("settings that cannot be read (a directory in their place) are off", async () => {
    fs.mkdirSync(path.join(dir, ".claude", "settings.local.json"));
    expect(await detect()).toEqual(offWith("kj harden --sandbox"));
  });

  it.each([
    [{ ok: false, reason: "socat is not installed", remedy: "install socat" }, "socat is not installed; install socat"],
    [{ ok: false, reason: "the host sandbox does not run on win32" }, "the host sandbox does not run on win32"],
  ])("off where it cannot start: the detail and the fix say the reason and its remedy", async (probed, fix) => {
    expect(await detect({ probe: () => probed })).toEqual(offWith(fix));
  });

  it.each([
    ["not Claude Code", { detectHost: () => "codex" }],
    ["no known host", { detectHost: () => null }],
    ["the Sentinel is not wired", { sentinelWired: () => false }],
  ])("hidden: %s", async (_name, over) => {
    expect(await detect(over)).toMatchObject({ ok: true, hidden: true });
  });

  it("reads the real wiring by default: a project without it is not listed", async () => {
    const check = createSandboxStateCheck({ projectDir: dir, deps: { detectHost: () => "claude" } });
    expect(await check.detect()).toMatchObject({ ok: true, hidden: true });
  });

  it.each(["detectHost", "sentinelWired", "probe"])("never throws when %s does, and says it", async (name) => {
    const res = await detect({ [name]: () => { throw new Error("boom"); } });
    expect(res).toMatchObject({ ok: true, severity: "info" });
    expect(res.detail).toContain("boom");
  });

  it("never fails the doctor", async () => {
    const report = await runChecks([createSandboxStateCheck({ projectDir: dir, deps: deps() })], { config: {} }, { mode: "check-only" });
    expect(report.checks[0]).toMatchObject({ name: "sandbox-state", label: "Host sandbox", status: "OK", detail: `${SANDBOX_OFF}; turn it on: kj harden --sandbox`, fix: "kj harden --sandbox" });
  });
});
