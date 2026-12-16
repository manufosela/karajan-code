// HU-5795 (#5795): on Windows kj is kj.cmd, which Node runs only through cmd.exe, and cmd.exe
// rewrites the arguments. The Sentinel runs the script the shim names with node, no shell.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { kjShimOnPath, kjShimScript, runKj, startKj } from "../../src/harden/sentinel/sentinel-lib.mjs";

const DIR = fileURLToPath(new URL("../../src/harden/sentinel/", import.meta.url));
const NPM = String.raw`C:\Users\José\AppData\Roaming\npm`;
const SHIM = String.raw`C:\Users\José\AppData\Roaming\npm\kj.cmd`;
const SCRIPT = String.raw`C:\Users\José\AppData\Roaming\npm\node_modules\karajan-code\bin\kj.js`;
// What npm's cmd-shim writes for a .js bin, today and in its older form.
const CMD_SHIM = String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\karajan-code\bin\kj.js" %*
`;
const OLD_CMD_SHIM = String.raw`@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\node_modules\karajan-code\bin\kj.js" %*
) ELSE (
  @SETLOCAL
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\node_modules\karajan-code\bin\kj.js" %*
)
`;

describe("kjShimScript", () => {
  const read = (text) => () => text;
  const exists = (file) => file === SCRIPT;

  it.each([["cmd-shim", CMD_SHIM], ["older cmd-shim", OLD_CMD_SHIM]])("reads the absolute script a %s runs", (_form, text) => {
    expect(kjShimScript(SHIM, read(text), exists)).toBe(SCRIPT);
  });

  it("gives null for a shim it does not recognise, cannot read, or whose script is not there", () => {
    expect(kjShimScript(SHIM, read(String.raw`@echo off
"C:\kj\node\kj.cmd" %*`), exists)).toBeNull();
    expect(kjShimScript(SHIM, () => { throw new Error("EACCES"); }, exists)).toBeNull();
    expect(kjShimScript(SHIM, read(CMD_SHIM), () => false)).toBeNull();
    expect(kjShimScript(null, read(CMD_SHIM), exists)).toBeNull();
  });
});

describe("kjShimOnPath", () => {
  const on = (...files) => (file) => files.includes(file);
  const NODE = String.raw`C:\Program Files\nodejs`;
  const REPO = String.raw`C:\Users\José\src\app`;

  it("finds the first kj.cmd on PATH, a quoted entry read as cmd.exe reads it", () => {
    const path = [String.raw`C:\Windows`, `"${NODE}"`, NPM].join(";");
    expect(kjShimOnPath(path, on(`${NODE}\\kj.cmd`, SHIM))).toBe(`${NODE}\\kj.cmd`);
  });

  it("reads a relative entry against the working directory, as execvp does, and finds the kj.cmd there", () => {
    const local = String.raw`${REPO}\node_modules\.bin\kj.cmd`;
    expect(kjShimOnPath(String.raw`node_modules\.bin;${NPM}`, on(local, SHIM), REPO)).toBe(local);
    expect(kjShimOnPath(`.;${NPM}`, on(`${REPO}\\kj.cmd`, SHIM), REPO)).toBe(`${REPO}\\kj.cmd`);
  });

  it("never searches the working directory on its own: no relative entry, or only empty ones, finds nothing there", () => {
    expect(kjShimOnPath(NPM, on(`${REPO}\\kj.cmd`), REPO)).toBeNull();
    expect(kjShimOnPath(`;"";${NPM};`, on(`${REPO}\\kj.cmd`), REPO)).toBeNull();
  });

  it("gives null when the single-file kj.exe comes first, or there is no kj", () => {
    expect(kjShimOnPath(String.raw`C:\kj;` + NPM, on(String.raw`C:\kj\kj.exe`, SHIM))).toBeNull();
    expect(kjShimOnPath(NPM, on())).toBeNull();
    expect(kjShimOnPath("", on(SHIM))).toBeNull();
  });
});

describe.each([["runKj", runKj], ["startKj", startKj]])("%s", (_name, kj) => {
  const opts = { cwd: "/repo", encoding: "utf8" };
  const script = () => SCRIPT;

  it("on win32 runs the script kj.cmd names with this node, no shell", () => {
    const run = vi.fn(() => "result");
    expect(kj(["hu", "take", "HU-1"], opts, { platform: "win32", run, script })).toBe("result");
    expect(run.mock.calls).toStrictEqual([[process.execPath, [SCRIPT, "hu", "take", "HU-1"], opts]]);
  });

  it("on win32 looks for the shim from the working directory kj will run in", () => {
    const look = vi.fn(() => SCRIPT);
    kj(["hu", "take", "HU-1"], opts, { platform: "win32", run: vi.fn(), script: look });
    expect(look.mock.calls).toStrictEqual([["/repo"]]);
  });

  it("on win32 hands kj every argument byte for byte: newlines, quotes, cmd.exe metacharacters", () => {
    const cmd = 'gh pr \\\nmerge 123 && echo "a&b|c%d^e!f" \r\n{"k":"v w"}';
    const run = vi.fn();
    kj(["merge-gate", "--for-command", cmd], opts, { platform: "win32", run, script });
    expect(run.mock.calls[0][1]).toStrictEqual([SCRIPT, "merge-gate", "--for-command", cmd]);
  });

  it("on win32 with no script to run, runs kj directly as before, so a kj.exe answers", () => {
    const run = vi.fn(() => "result");
    expect(kj(["hu", "take", "HU-1"], opts, { platform: "win32", run, script: () => null })).toBe("result");
    expect(run.mock.calls).toStrictEqual([["kj", ["hu", "take", "HU-1"], opts]]);
  });

  it("elsewhere runs kj directly, unchanged, and never looks for a shim", () => {
    const run = vi.fn();
    const look = vi.fn();
    kj(["hu", "take", "HU-1"], opts, { platform: "linux", run, script: look });
    expect(run.mock.calls).toStrictEqual([["kj", ["hu", "take", "HU-1"], opts]]);
    expect(look).not.toHaveBeenCalled();
  });
});

describe("a missing kj on win32 fails as it does today", () => {
  const opts = { env: { PATH: "/nowhere-kj" }, encoding: "utf8" };
  const deps = { platform: "win32", script: () => null };

  it("runKj answers ENOENT with no status, so every caller keeps its fail-closed path", () => {
    const res = runKj(["--version"], opts, deps);
    expect(res.error?.code).toBe("ENOENT");
    expect(res.status).toBeNull();
  });

  it("startKj's child reports ENOENT, which sessionstart already ignores", async () => {
    const child = startKj(["board", "start"], { ...opts, stdio: "ignore" }, deps);
    const outcome = await new Promise((resolve) => {
      child.on("error", (err) => resolve(err.code));
      child.on("exit", (code) => resolve(`exit ${code}`));
    });
    expect(outcome).toBe("ENOENT");
  });
});

describe("sentinel sources", () => {
  it("no script spawns kj without the helper", () => {
    const direct = /spawn(Sync)?\(\s*["']kj["']|run: spawn(Sync)?\b/;
    const offenders = fs.readdirSync(DIR).filter((f) => direct.test(fs.readFileSync(DIR + f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
