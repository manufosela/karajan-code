// HU-6169: hook-guards reads only executed kj-hook calls, never quoted text.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHookGuardChecks } from "../../src/checks/hook-guards.js";
import { guardCommand } from "../../src/harden/harness-hooks.js";
import { GUARD_PROBE } from "../../src/harden/sentinel-guards.js";

let dir;
const probeOf = (names) => ({ onPath: () => true, probe: () => ({ stderr: `kj-hook: "${GUARD_PROBE}" is not a Sentinel guard (${names.join(", ")}) — run kj harden` }) });
const detect = (names) => getHookGuardChecks({ projectDir: dir, ...probeOf(names) })[0].detect();
const wire = (hooks) => {
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.local.json"), JSON.stringify({ hooks }));
};
const hook = (command) => [{ hooks: [{ type: "command", command }] }];

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hook-guards-6169-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("HU-6169 hook-guards ignores quoted text", () => {
  it("passes for every guardCommand form and bare kj-hook when all guards are known", async () => {
    wire({
      PreToolUse: hook(guardCommand("pretooluse-sentinel", { blocking: true, viaKj: false })),
      PostToolUse: hook(guardCommand("posttooluse", { blocking: false, viaKj: false })),
      UserPromptSubmit: hook(guardCommand("presence", { failOpen: true, viaKj: false })),
      Stop: hook("kj-hook stop"),
    });
    expect((await detect(["pretooluse-sentinel", "posttooluse", "presence", "stop"])).ok).toBe(true);
  });

  it("fails naming only the unknown guard in every form kj writes or wrote", async () => {
    const cases = [
      ["MARKER_BLK", guardCommand("MARKER_BLK", { blocking: true, viaKj: false })],
      ["MARKER_NBLK", guardCommand("MARKER_NBLK", { blocking: false, viaKj: false })],
      ["MARKER_OPEN", guardCommand("MARKER_OPEN", { failOpen: true, viaKj: false })],
      ["MARKER_BARE", "kj-hook MARKER_BARE"],
    ];
    for (const [name, command] of cases) {
      wire({ PreToolUse: hook(command), Stop: hook(guardCommand("stop", { viaKj: false })) });
      const res = await detect(["stop"]);
      expect(res.ok).toBe(false);
      expect(res.detail).toBe(`.claude/settings.local.json PreToolUse → kj-hook ${name}`);
    }
  });

  it("ignores quoted text while seeing kj-hook calls after ;, &&, or a line break", async () => {
    wire({
      PreToolUse: hook('echo "kj-hook MARKER_DQ"; kj-hook MARKER_SEMI'),
      PostToolUse: hook("echo 'kj-hook MARKER_SQ' && kj-hook MARKER_AND"),
      Stop: hook("true\nkj-hook MARKER_NL"),
    });
    expect((await detect(["MARKER_SEMI", "MARKER_AND", "MARKER_NL"])).ok).toBe(true);
    const res = await detect(["other"]);
    expect(res.ok).toBe(false);
    expect(res.detail).toBe(".claude/settings.local.json PreToolUse → kj-hook MARKER_SEMI; .claude/settings.local.json PostToolUse → kj-hook MARKER_AND; .claude/settings.local.json Stop → kj-hook MARKER_NL");
  });
});
