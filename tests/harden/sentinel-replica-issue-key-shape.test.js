// HU-5668 (#5665): an `id` clears a replica only with the shape of an issue key (TEAM-123).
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

let dir, idEnv, bin;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentinel-keyshape-"));
  execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init && git checkout -q -b feat/HU-7-demo", { cwd: dir });
  installSentinelHooks({ projectDir: dir });
  placeGuardCopies(dir);
  idEnv = declareTestIdentity(dir);
  const state = { sessions: { s1: { edited_sources: [], edited_tests: [], escapes: [], errors: [], blocks: 0, rag_index_empty: true } } };
  fs.writeFileSync(path.join(dir, ".karajan", "harness", "sentinel-state.json"), JSON.stringify(state));
  bin = path.join(dir, "fakebin");
  fs.mkdirSync(bin);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const CODER_ONLY_VARS = new Set(["KJ_POLICY_ROLE", "CLAUDE_CODE_CHILD_SESSION"]);
const shellEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !CODER_ONLY_VARS.has(name)));
const hook = (file, tool_name, tool_input, tool_response) => spawnSync("node", [path.join(dir, ".karajan", "harness", file)], {
  input: JSON.stringify({ session_id: "s1", tool_name, tool_input, tool_response }),
  encoding: "utf8", cwd: dir,
  env: { ...shellEnv(), ...idEnv, PATH: `${bin}:${process.env.PATH}` },
});
const answer = (body) => ({ content: [{ type: "text", text: JSON.stringify(body) }] });

describe("an id clears a replica only as an issue key", () => {
  it.each(["back-559", "BACK559", "BACK-", "BACK-559-x"])("the id %s never clears a replica", (ref) => {
    const take = { id: "HU-7", status: "running", taken: true, replica: `move ${ref} now`, replicaRef: ref, replicaMcp: "linear" };
    fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n[ "$1 $2" = "hu tier" ] && { echo '{"tier":null}'; exit 0; }\n[ "$1 $2" = "hu take" ] && { echo '${JSON.stringify(take)}'; exit 0; }\nexit 0\n`, { mode: 0o755 });
    hook("pretooluse-sentinel.mjs", "Edit", { file_path: path.join(dir, "src", "a.js") });
    hook("posttooluse.mjs", "mcp__claude_ai_Linear__get_issue", { id: ref }, answer({ id: ref, status: "In Progress" }));
    expect(hook("pretooluse-sentinel.mjs", "Bash", { command: "git commit -m x" }).status).toBe(2);
  });
});
