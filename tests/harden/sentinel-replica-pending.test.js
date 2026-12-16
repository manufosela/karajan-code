// KJC-TSK-1888 (ADR 0073): a taken card's replica on the external board is In Progress before the
// work advances. The take leaves it pending; commit and PR stop until that board's MCP confirms it.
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sentinel-replica-"));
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
const fakeKj = (take) => fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\n[ "$1 $2" = "hu tier" ] && { echo '{"tier":null}'; exit 0; }\n[ "$1 $2" = "hu take" ] && { echo '${JSON.stringify(take)}'; exit 0; }\nexit 0\n`, { mode: 0o755 });
const hook = (file, tool_name, tool_input, tool_response) => spawnSync("node", [path.join(dir, ".karajan", "harness", file)], {
  input: JSON.stringify({ session_id: "s1", tool_name, tool_input, tool_response }),
  encoding: "utf8", cwd: dir,
  env: { ...shellEnv(), ...idEnv, PATH: `${bin}:${process.env.PATH}` },
});
const edit = () => hook("pretooluse-sentinel.mjs", "Edit", { file_path: path.join(dir, "src", "a.js") });
const bash = (command) => hook("pretooluse-sentinel.mjs", "Bash", { command });
const answer = (body, extra = {}) => ({ content: [{ type: "text", text: JSON.stringify(body) }], ...extra });
const mcpRaw = (tool, cardId, response, server = "planning-game-personal") => hook("posttooluse.mjs", `mcp__${server}__${tool}`, { cardId }, response);
const mcp = (tool, cardId, status, server) => mcpRaw(tool, cardId, answer({ card: { cardId, status } }), server);
const TAKEN = { id: "HU-7", status: "running", taken: true, replica: "move KJC-TSK-9 to In Progress in Planning Game now", replicaRef: "KJC-TSK-9", replicaMcp: "planning-game" };
const LINEAR_TAKEN = { id: "HU-7", status: "running", taken: true, replica: "move BACK-559 to In Progress in Linear now", replicaRef: "BACK-559", replicaMcp: "linear" };

describe("Sentinel: a taken card's replica moves on its board before the work advances", () => {
  it("commit and PR stop, naming the replica, until its board's MCP says it is In Progress", () => {
    fakeKj(TAKEN);
    expect(edit().status).toBe(0);
    // Codex on #5450: git's global options before the subcommand are the same commit.
    for (const cmd of ["git commit -m x", "git -C . commit -m x", "git -c user.name=T commit -m x", "gh pr create --title t", "gh --repo o/r pr create", "gh -R o/r pr create"]) {
      const r = bash(cmd);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/KJC-TSK-9.*In Progress.*reconnect/s);
    }
    mcp("get_card", "KJC-TSK-8", "In Progress");
    mcp("update_card", "KJC-TSK-9", "To Do");
    // Review on this PR: a failed call that echoes the card, or another object In Progress, proves nothing.
    mcpRaw("update_card", "KJC-TSK-9", answer({ cardId: "KJC-TSK-9", status: "In Progress", error: "transition refused" }));
    mcpRaw("update_card", "KJC-TSK-9", answer({ card: { cardId: "KJC-TSK-9", status: "In Progress" } }, { isError: true }));
    mcpRaw("update_card", "KJC-TSK-9", answer({ result: { error: "transition refused", card: { cardId: "KJC-TSK-9", status: "In Progress" } } }));
    mcpRaw("update_card", "KJC-TSK-9", answer({ card: { cardId: "KJC-TSK-9", status: "To Do", parent: { cardId: "KJC-PCS-1", status: "In Progress" } } }));
    mcp("update_card", "KJC-TSK-9", "In Progress", "claude_ai_Linear"); // another board's MCP
    expect(bash("git commit -m x").status).toBe(2);
    // Hosts spell the same server with hyphens or underscores (Codex: planning_game_personal).
    mcp("update_card", "KJC-TSK-9", "In Progress", "planning_game_personal");
    expect(bash("git commit -m x").status).toBe(0);
  });

  // Codex on #5450: the host may hand the answer as JSON text, as the bare array of parts, or wrapped twice.
  const part = (body) => [{ type: "text", text: JSON.stringify(body) }];
  it.each([
    ["JSON text", (body) => JSON.stringify(body)],
    ["the bare array of parts", part],
    ["a content wrapped twice", (body) => ({ content: part({ content: part(body) }) })],
  ])("reads an answer given as %s", (_name, shape) => {
    fakeKj(TAKEN);
    expect(edit().status).toBe(0);
    mcpRaw("update_card", "KJC-TSK-9", shape({ card: { cardId: "KJC-TSK-9", status: "In Progress" } }));
    expect(bash("git commit -m x").status).toBe(0);
  });

  it("a card with no replica leaves nothing pending", () => {
    fakeKj({ ...TAKEN, replica: null, replicaRef: null });
    expect(edit().status).toBe(0);
    expect(bash("git commit -m x").status).toBe(0);
  });

  // HU-5668 (#5665): Linear MCP save_issue/get_issue returns the issue key in `id`, not `identifier`.
  it.each(["save_issue", "get_issue"])("Linear MCP %s with an issue-key id clears the pending replica and unblocks commits", (tool) => {
    fakeKj(LINEAR_TAKEN);
    expect(edit().status).toBe(0);
    const blocked = bash("git commit -m x");
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toMatch(/BACK-559/);
    mcpRaw(tool, "BACK-559", answer({ id: "BACK-559", status: "Todo" }), "claude_ai_Linear");
    mcpRaw(tool, "BACK-559", answer({ id: "BACK-559", status: "Todo", state: { id: "aaaaaaaa-1234-4ccc-8ddd-eeeeeeeeeeee", status: "In Progress" } }), "claude_ai_Linear");
    mcpRaw(tool, "BACK-559", answer({ id: "BACK-559", status: "In Progress" }), "planning-game-personal");
    expect(bash("git commit -m x").status).toBe(2);
    mcpRaw(tool, "BACK-559", answer({ id: "BACK-559", status: "In Progress" }), "claude_ai_Linear");
    expect(bash("git commit -m x").status).toBe(0);
  });

  it.each([
    ["a Linear UUID", "aaaaaaaa-1234-4ccc-8ddd-eeeeeeeeeeee"],
    ["a numeric object id", "12345"],
    ["a slug object id", "cycle-active"],
    ["an underscore object id", "usr_123"],
  ])("id only counts with the shape of an issue key: %s (%s) never clears a replica", (_kind, nonKeyId) => {
    fakeKj({ ...LINEAR_TAKEN, replica: `move ${nonKeyId} to In Progress in Linear now`, replicaRef: nonKeyId });
    expect(edit().status).toBe(0);
    expect(bash("git commit -m x").status).toBe(2);
    mcpRaw("save_issue", nonKeyId, answer({ id: nonKeyId, status: "In Progress" }), "claude_ai_Linear");
    mcpRaw("get_issue", nonKeyId, answer({ id: nonKeyId, status: "In Progress" }), "claude_ai_Linear");
    expect(bash("git commit -m x").status).toBe(2);
  });

  it.each([
    ["identifier", LINEAR_TAKEN, "get_issue", "BACK-559", { id: "aaaaaaaa-1234-4ccc-8ddd-eeeeeeeeeeee", identifier: "BACK-559", status: "In Progress" }, "claude_ai_Linear"],
    ["cardId", TAKEN, "update_card", "KJC-TSK-9", { card: { id: "doc-abc", cardId: "KJC-TSK-9", status: "In Progress" } }, "planning-game-personal"],
  ])("%s still clears its replica even alongside a non-key id", (_field, taken, tool, ref, body, server) => {
    fakeKj(taken);
    expect(edit().status).toBe(0);
    expect(bash("git commit -m x").status).toBe(2);
    mcpRaw(tool, ref, answer(body), server);
    expect(bash("git commit -m x").status).toBe(0);
  });

  // HU-5703 (#5703): a card in review is past In Progress; the Linear integration keeps it there.
  it.each(["In Review", "in_review", "Review", "in-review"])("a replica shown as %s counts as moved", (status) => {
    fakeKj(LINEAR_TAKEN);
    expect(edit().status).toBe(0);
    expect(bash("git commit -m x").status).toBe(2);
    mcpRaw("get_issue", "BACK-559", answer({ id: "BACK-559", status }), "claude_ai_Linear");
    expect(bash("git commit -m x").status).toBe(0);
  });

  it.each(["Todo", "Backlog", "Pending"])("a replica shown as %s stays pending and the block names what was read", (status) => {
    fakeKj(LINEAR_TAKEN);
    expect(edit().status).toBe(0);
    expect(bash("git commit -m x").stderr).not.toMatch(/last showed/);
    mcpRaw("get_issue", "BACK-559", answer({ id: "BACK-559", status }), "claude_ai_Linear");
    const blocked = bash("git commit -m x");
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain(`(the board last showed it as: ${status})`);
  });

  it("a failed answer or another board's answer records no status", () => {
    fakeKj(LINEAR_TAKEN);
    expect(edit().status).toBe(0);
    mcpRaw("get_issue", "BACK-559", answer({ id: "BACK-559", status: "Todo" }, { isError: true }), "claude_ai_Linear");
    mcpRaw("get_issue", "BACK-559", answer({ id: "BACK-559", status: "Todo" }), "planning-game-personal");
    expect(bash("git commit -m x").stderr).not.toMatch(/last showed/);
  });

  it("a failed Linear answer carrying an issue-key id still clears nothing", () => {
    fakeKj(LINEAR_TAKEN);
    expect(edit().status).toBe(0);
    mcpRaw("save_issue", "BACK-559", answer({ id: "BACK-559", status: "In Progress", error: "transition refused" }), "claude_ai_Linear");
    mcpRaw("save_issue", "BACK-559", answer({ id: "BACK-559", status: "In Progress" }, { isError: true }), "claude_ai_Linear");
    mcpRaw("get_issue", "BACK-559", answer({ result: { error: "permission denied", issue: { id: "BACK-559", status: "In Progress" } } }), "claude_ai_Linear");
    expect(bash("git commit -m x").status).toBe(2);
  });
});
