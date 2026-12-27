// KJC-TSK-0710 — the TOOL gate: rules imposed at tool time, not remembered.
// Field case 2026-08-02: "instructions weren't enough — the environment must
// impose them" (the offending agent's own advice). Tests run the REAL script
// through the hooks protocol (JSON on stdin, exit 2 = block).

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { guardCommand, installHarnessHooks, kjHookOnPath, mergeClaudeHooks } from "../../src/harden/harness-hooks.js";

let dir, script;
const runHook = (payload, env = {}) =>
  spawnSync("node", [script], { input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, ...env } });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-toolgate-"));
  installHarnessHooks({ projectDir: dir });
  // KJC-TSK-1208 (ADR 0030): the gate runs from the package; it needs no project.
  script = fileURLToPath(new URL("../../src/harden/sentinel/pretooluse.mjs", import.meta.url));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("pretooluse script", () => {
  it("blocks Write over an EXISTING file (use Edit) with no escape (ADR 0015), allows new files", () => {
    const existing = path.join(dir, "a.js");
    fs.writeFileSync(existing, "x");
    const blocked = runHook({ tool_name: "Write", tool_input: { file_path: existing } });
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/Edit/);
    expect(blocked.stderr).not.toContain("KJ_ALLOW");
    expect(runHook({ tool_name: "Write", tool_input: { file_path: path.join(dir, "new.js") } }).status).toBe(0);
    expect(runHook({ tool_name: "Write", tool_input: { file_path: existing } }, { KJ_ALLOW_WRITE: "1" }).status).toBe(2);
  });

  it("no longer judges Bash: writes through the shell are the Sentinel's bash-write guard", () => {
    const cmd = { tool_name: "Bash", tool_input: { command: "python3 -c 'import json; json.dump(d, open(\"cfg.json\",\"w\"))'" } };
    expect(runHook(cmd).status).toBe(0);
  });

  it("never crashes the tool flow on garbage input (fail open with exit 0)", () => {
    expect(spawnSync("node", [script], { input: "not-json", encoding: "utf8" }).status).toBe(0);
  });
});

describe("installHarnessHooks settings merge", () => {
  it("is idempotent and preserves the user's existing settings", () => {
    const settings = path.join(dir, ".claude", "settings.local.json");
    fs.writeFileSync(settings, JSON.stringify({ model: "opus", hooks: { PreToolUse: [{ matcher: "Grep", hooks: [{ type: "command", command: "echo mine" }] }] } }));
    installHarnessHooks({ projectDir: dir });
    installHarnessHooks({ projectDir: dir });
    const cfg = JSON.parse(fs.readFileSync(settings, "utf8"));
    expect(cfg.model).toBe("opus");
    const all = JSON.stringify(cfg.hooks.PreToolUse);
    expect(all).toContain("echo mine");
    expect((all.match(/then (kj-hook|kj sentinel hook) pretooluse;/g) || []).length).toBe(2); // Write + Bash, once each
  });

  // KJC-TSK-1204 (ADR 0030): the hook runs the guard from the installed kj.
  it("replaces the old wiring to the project's copy with the package runner", () => {
    const settings = path.join(dir, ".claude", "settings.local.json");
    const legacy = { type: "command", command: `node ${path.join(".karajan", "harness", "pretooluse.mjs")}` };
    fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Write", hooks: [legacy] }] } }));
    installHarnessHooks({ projectDir: dir });
    const all = JSON.stringify(JSON.parse(fs.readFileSync(settings, "utf8")).hooks.PreToolUse);
    expect(all).not.toContain("node .karajan");
    expect(all).toMatch(/(kj-hook|kj sentinel hook) pretooluse;/);
  });
});

// KJC-BUG-0403: a project wired through kj sentinel hook, hardened again once kj-hook is on
// the PATH, must end with one hook per guard, not both runners.
describe("switching runner", () => {
  it("replaces the other runner's command for the same guard instead of adding a second hook", () => {
    const settings = path.join(dir, ".claude", "settings.local.json");
    const viaKj = { type: "command", command: guardCommand("pretooluse", { blocking: true, viaKj: true }) };
    fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Write", hooks: [viaKj] }, { matcher: "Bash", hooks: [viaKj] }] } }));
    mergeClaudeHooks({ projectDir: dir, logger: { info() {}, warn() {} }, entries: [{ event: "PreToolUse", matcher: "Write", script: "pretooluse.mjs" }, { event: "PreToolUse", matcher: "Bash", script: "pretooluse.mjs" }], viaKj: false });
    const all = JSON.stringify(JSON.parse(fs.readFileSync(settings, "utf8")).hooks.PreToolUse);
    expect(all).not.toContain("kj sentinel hook pretooluse;");
    expect((all.match(/then kj-hook pretooluse;/g) || []).length).toBe(2);
  });
});

describe("guardCommand", () => {
  const sh = (command, PATH) => spawnSync("sh", ["-c", command], { input: "{}", encoding: "utf8", env: { ...process.env, PATH } });
  const fakeBin = (name, code) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-fakebin-"));
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
    return bin;
  };

  it("kj-hook when it is on the PATH, else kj sentinel hook (single-file kj, or a linked kj predating kj-hook)", () => {
    expect(guardCommand("stop", { viaKj: true })).toContain("then kj sentinel hook stop;");
    expect(guardCommand("stop", { viaKj: false })).toContain("then kj-hook stop;");
  });

  it("without the runner, a hook before a tool blocks and any other one warns and passes", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "kj-nobin-"));
    const blocking = sh(guardCommand("pretooluse-sentinel", { blocking: true, viaKj: false }), `${empty}:/usr/bin:/bin`);
    expect(blocking.status).toBe(2);
    expect(blocking.stderr).toMatch(/kj-hook no está en el PATH/);
    expect(sh(guardCommand("posttooluse", { viaKj: false }), `${empty}:/usr/bin:/bin`).status).toBe(0);
  });

  it("the guard's own verdict reaches the host unchanged", () => {
    const bin = fakeBin("kj-hook", 2);
    expect(sh(guardCommand("stop", { viaKj: false }), `${bin}:/usr/bin:/bin`).status).toBe(2);
  });
});

describe("kjHookOnPath ignores provisioned Node bin (HU-6167)", () => {
  let prevHome;
  let prevPath;
  let fakeHome;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevPath = process.env.PATH;
    fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hook-path-"));
    process.env.HOME = fakeHome;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  const makeHookBin = (binDir) => {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, "kj-hook"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  };

  it("returns false and wires kj sentinel hook when kj-hook is only in ~/.karajan/node/bin", () => {
    const provisionedBin = path.join(fakeHome, ".karajan", "node", "bin");
    const projectDir = fs.mkdtempSync(path.join(fakeHome, "proj-"));
    makeHookBin(provisionedBin);
    process.env.PATH = `${provisionedBin}:/usr/bin:/bin`;

    expect(kjHookOnPath()).toBe(false);

    installHarnessHooks({ projectDir });
    const all = JSON.stringify(JSON.parse(fs.readFileSync(path.join(projectDir, ".claude", "settings.local.json"), "utf8")).hooks.PreToolUse);
    expect(all).toContain("kj sentinel hook pretooluse;");
    expect(all).not.toContain("kj-hook pretooluse;");
  });

  it("returns true when kj-hook is in another PATH folder even if ~/.karajan/node/bin is first", () => {
    const provisionedBin = path.join(fakeHome, ".karajan", "node", "bin");
    const userBin = path.join(fakeHome, ".local", "bin");
    makeHookBin(provisionedBin);
    makeHookBin(userBin);
    process.env.PATH = `${provisionedBin}:${userBin}:/usr/bin:/bin`;

    expect(kjHookOnPath()).toBe(true);
  });

  it("returns true when kj-hook is on PATH outside ~/.karajan/node/bin and false when absent", () => {
    const userBin = path.join(fakeHome, "custom-bin");
    process.env.PATH = "/usr/bin:/bin";
    expect(kjHookOnPath()).toBe(false);

    makeHookBin(userBin);
    process.env.PATH = `${userBin}:/usr/bin:/bin`;
    expect(kjHookOnPath()).toBe(true);
  });
});
