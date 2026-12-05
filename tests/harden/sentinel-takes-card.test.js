// KJC-TSK-1887 (ADR 0073): the first code edit of a session on a card's branch takes the card
// (kj hu take), once per card; a card kj cannot take stops the edit. kj is a fake at the front of PATH.
import { spawnSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";
import { placeGuardCopies } from "./_guard-copies.js";
import { declareTestIdentity } from "./_test-identity.js";
import { pinSentinelLanguage } from "./_sentinel-lang.js";

pinSentinelLanguage("en");

let dir, gate, idEnv, bin, statePath;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentinel-take-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/HU-7-demo", { cwd: dir });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  gate = path.join(dir, ".karajan", "harness", "pretooluse-sentinel.mjs");
  statePath = path.join(dir, ".karajan", "harness", "sentinel-state.json");
  fs.writeFileSync(statePath, JSON.stringify({ sessions: { s1: { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0, rag_index_empty: true } } }));
  bin = path.join(dir, "fakebin");
  fs.mkdirSync(bin);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const CODER_ONLY_VARS = new Set(["KJ_POLICY_ROLE", "CLAUDE_CODE_CHILD_SESSION"]);
const shellEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !CODER_ONLY_VARS.has(name)));
const calls = () => path.join(dir, "kj-calls.txt");
// kj hu tier: no tier (the delegate gate stays out); kj hu take: what `take` says.
const fakeKj = (take) => fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\necho "$@" >> ${calls()}\n[ "$1 $2" = "hu tier" ] && { echo '{"tier":null}'; exit 0; }\n[ "$1 $2" = "hu take" ] && { ${take} }\nexit 0\n`, { mode: 0o755 });
const edit = (file, env = {}) => spawnSync("node", [gate], {
  input: JSON.stringify({ session_id: "s1", tool_name: "Edit", tool_input: { file_path: path.join(dir, file) } }),
  encoding: "utf8",
  env: { ...shellEnv(), ...idEnv, PATH: `${bin}:${process.env.PATH}`, ...env },
});
const takes = () => (fs.existsSync(calls()) ? fs.readFileSync(calls(), "utf8").match(/hu take HU-7/g) ?? [] : []);

describe("Sentinel: the first code edit takes the branch's card", () => {
  it("takes it with kj hu take, once per card and session", () => {
    fakeKj(`echo '{"id":"HU-7","status":"running","taken":true,"replica":null}'; exit 0;`);
    expect(edit("src/a.js").status).toBe(0);
    expect(edit("src/b.js").status).toBe(0);
    expect(takes()).toHaveLength(1);
  });

  it("a card kj cannot take stops the edit with kj's reason, and the next edit tries again", () => {
    fakeKj(`echo 'HU-7 is held by ana since 2026-12-05: taking it over is explicit' >&2; exit 1;`);
    const first = edit("src/a.js");
    expect(first.status).toBe(2);
    expect(first.stderr).toMatch(/HU-7.*held by ana/);
    expect(edit("src/a.js").status).toBe(2);
    expect(takes()).toHaveLength(2);
  });

  // Codex on #5443 (KJC-BUG-0207): a kj that cannot start lets its session edit exactly the file that breaks it.
  it("a kj broken by a source file still lets the session repair that file, and only that one", () => {
    fakeKj(`printf '%s\\n' '${path.join(dir, "src", "a.js")}:3' 'SyntaxError: Unexpected token' >&2; exit 1;`);
    expect(edit("src/a.js").status).toBe(0);
    expect(edit("src/b.js").status).toBe(2);
  });

  // Review on #5443: an ESM startup ReferenceError names its file only in a stack frame.
  it("finds the breaking file in an ESM stack frame too", () => {
    const frame = `    at file://${path.join(dir, "src", "a.js")}:3:7`;
    fakeKj(`printf '%s\\n' 'ReferenceError: foo is not defined' '${frame}' '    at ModuleJob.run (node:internal/modules/esm/module_job:271:25)' >&2; exit 1;`);
    expect(edit("src/a.js").status).toBe(0);
    expect(edit("src/b.js").status).toBe(2);
  });

  it.each([
    ["a parenthesized frame whose path has spaces", "my project", (p) => `at init (${p}:3:7)`],
    ["a parenthesized frame whose path has parentheses", "project (dev)", (p) => `at init (${p}:3:7)`],
    ["a bare frame whose path has parentheses", "project (dev)", (p) => `at ${p}:3:7`],
    ["a bare frame whose path has an unbalanced parenthesis", "project (", (p) => `at ${p}:3:7`],
  ])("reads %s", (_name, folder, frameOf) => {
    const frame = `    ${frameOf(path.join(dir, folder, "a.js"))}`;
    fakeKj(`printf '%s\\n' 'ReferenceError: foo is not defined' '${frame}' >&2; exit 1;`);
    expect(edit(`${folder}/a.js`).status).toBe(0);
    expect(edit("src/b.js").status).toBe(2);
  });

  it("prefers the error header, spaces and all, over a frame of the module that required it", () => {
    const header = path.join(dir, "my project", "broken.cjs") + ":3";
    const caller = `    at Object.<anonymous> (${path.join(dir, "src", "caller.js")}:1:1)`;
    fakeKj(`printf '%s\\n' '${header}' 'SyntaxError: Unexpected token' '${caller}' >&2; exit 1;`);
    expect(edit("my project/broken.cjs").status).toBe(0);
    expect(edit("src/caller.js").status).toBe(2);
  });

  it("a module kj cannot resolve names no file to repair: a frame of its caller does not open the edit", () => {
    const caller = `    at Object.<anonymous> (${path.join(dir, "src", "caller.js")}:1:1)`;
    fakeKj(`printf '%s\\n' "Error: Cannot find module 'left-pad'" '${caller}' >&2; exit 1;`);
    expect(edit("src/caller.js").status).toBe(2);
  });

  it("hands the agent the order to move the replica through its board's MCP", () => {
    fakeKj(`echo '{"id":"HU-7","status":"running","taken":true,"replica":"move KJC-TSK-9 to In Progress in Planning Game now, through that board MCP"}'; exit 0;`);
    const r = edit("src/a.js");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/move KJC-TSK-9 to In Progress in Planning Game/);
  });

  it("never runs for kj code's own coder, nor for a test file", () => {
    fakeKj("exit 1;");
    expect(edit("src/a.js", { KJ_POLICY_ROLE: "coder" }).status).toBe(0);
    expect(edit("tests/a.test.js").status).toBe(0);
    expect(takes()).toHaveLength(0);
  });
});
