import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { boardGate } from "../../src/review/board-pending.js";

const pending = (card, pr) => ({ card, pr });
const gate = (cards, unavailable = false, localCards = [], issueOverride) => {
  const pruned = [];
  const run = (_cmd, args) => {
    if (args[0] === "issue") {
      if (unavailable) throw new Error("MARKER_GH_OFFLINE");
      if (issueOverride) return JSON.stringify(issueOverride);
      const number = args[2];
      return JSON.stringify({ url: `https://github.com/example/repo/${number === "7" ? "pull" : "issues"}/${number}`, state: number === "7" ? "MERGED" : "OPEN", labels: number === "7" ? [] : [{ name: "kj:hu" }], assignees: [] });
    }
    if (args[0] === "pr" && args[1] === "list") return "[]";
    throw new Error("unavailable");
  };
  const result = boardGate({ sessionId: "s1", localCards, deps: { readState: () => ({ sessions: { s1: { pending_moves: cards } } }), run, prune: (sid, ids) => pruned.push([sid, ids]) } });
  return { result, pruned };
};
describe("HU-6370 board-sync", () => {
  it.each([
    ["done issue", { url: "https://github.com/org/board/issues/7", state: "CLOSED", labels: [{ name: "kj:done" }], assignees: [] }],
    ["issue assigned elsewhere", { url: "https://github.com/org/board/issues/7", state: "CLOSED", labels: [], assignees: [{ login: "MARKER_OTHER" }] }],
    ["pull request", { url: "https://github.com/org/board/pull/7", state: "MERGED", labels: [], assignees: [] }],
  ])("protects board identities when GitHub returns a %s", (_kind, issue) => {
    const cases = [
      { cards: ["HU-0007"], localCards: ["HU-0007"], isBoardId: () => false, calls: 0, kept: ["HU-0007"] },
      { cards: ["HU-7"], localCards: [], isBoardId: () => false, calls: 1, kept: issue.url.includes("/pull/") ? [] : ["HU-7"] },
      { cards: ["HU-7", "HU-7-A"], localCards: [], isBoardId: (id) => id === "HU-7", calls: 0, kept: ["HU-7", "HU-7-A"] },
      { cards: ["HU-0007"], localCards: ["HU-0007"], boardRepo: "org/board", calls: 0, kept: ["HU-0007"] },
    ];
    for (const scenario of cases) {
      const calls = [], pruned = [];
      const result = boardGate({ ...scenario, sessionId: "s1", deps: {
        readState: () => ({ sessions: { s1: { pending_moves: scenario.cards.map((card) => pending(card, 70)) } } }),
        readIdentity: () => ({ gh_user: "MARKER_ME" }),
        run: (cmd, args) => { if (cmd === "gh" && args[0] === "issue") { calls.push(args); return JSON.stringify(issue); } return "[]"; },
        prune: (_sid, ids) => pruned.push(...ids),
      } });
      expect(calls).toHaveLength(scenario.calls);
      expect(result.blocking.map((p) => p.card)).toEqual(scenario.kept);
      expect(pruned).toEqual(scenario.cards.filter((card) => !scenario.kept.includes(card)));
    }
  });

  it.each([
    ["missing board", null, false, 2, true],
    ["local board", "backend: local\n", false, 2, true],
    ["Linear HU board", "backend: linear\nlinear:\n  team: HU\n", false, 2, false],
    ["Linear ENG board and pull request", "backend: linear\nlinear:\n  team: ENG\n", true, 0, true],
  ])("handles %s through sentinel board-gate", (_name, config, pull, status, issueCalled) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-identity-"));
    try {
      const harness = path.join(dir, ".karajan", "harness"), bin = path.join(dir, "bin");
      fs.mkdirSync(harness, { recursive: true }); fs.mkdirSync(bin);
      if (config) fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), config.includes("backend: linear") ? `${config}  states:\n    pending: Todo\n    running: In Progress\n    done: Done\n    failed: Canceled\n    skipped: Backlog\n` : config);
      const stateFile = path.join(harness, "sentinel-state.json"), log = path.join(dir, "calls");
      fs.writeFileSync(stateFile, JSON.stringify({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }));
      const issue = pull ? { url: "https://github.com/org/board/pull/7", state: "MERGED", labels: [], assignees: [] } : { url: "https://github.com/org/board/issues/7", state: "CLOSED", labels: [{ name: "kj:done" }], assignees: [] };
      fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$MARKER_CALLS"\nif [ "$1" = issue ]; then echo '${JSON.stringify(issue)}'; else echo '[]'; fi\n`, { mode: 0o755 });
      const cli = fileURLToPath(new URL("../../src/cli.js", import.meta.url));
      const result = spawnSync(process.execPath, [cli, "sentinel", "board-gate", "--session", "s1", "--json"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MARKER_CALLS: log, LINEAR_API_KEY: randomUUID() } });
      const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("issue view")) : [];
      expect(result.status).toBe(status);
      expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).sessions.s1.pending_moves).toEqual(status === 2 ? [pending("HU-7", 70)] : []);
      if (!issueCalled) expect(calls).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it.each([
    ["done", { url: "https://github.com/org/board/issues/7", state: "CLOSED", labels: [{ name: "kj:done" }], assignees: [] }],
    ["held by another person", { url: "https://github.com/org/board/issues/7", state: "CLOSED", labels: [], assignees: [{ login: "MARKER_OTHER" }] }],
    ["a pull request", { url: "https://github.com/org/board/pull/7", state: "MERGED", labels: [], assignees: [] }],
  ])("keeps the pending move when the board is unreadable even if issue 7 is %s", (_description, issue) => {
    const calls = [], pruned = [];
    const result = boardGate({ boardRepo: null, sessionId: "s1", localCards: [], deps: {
      readState: () => ({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }),
      readIdentity: () => ({ gh_user: "MARKER_ME" }),
      run: (cmd, args) => { calls.push([cmd, ...args]); return args[0] === "issue" ? JSON.stringify(issue) : "[]"; },
      prune: (sid, ids) => pruned.push([sid, ids]),
    } });
    expect(calls.filter(([cmd, action, verb]) => cmd === "gh" && action === "issue" && verb === "view")).toEqual([]);
    expect(pruned).toEqual([]);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]);
  });
  it.each([["unknown backend", "backend: MARKER_UNKNOWN\n"], ["broken YAML", "backend: [\n"]])("keeps the pending move through the CLI with %s", (_description, config) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-unreadable-"));
    try {
      const harness = path.join(dir, ".karajan", "harness"), bin = path.join(dir, "bin");
      fs.mkdirSync(harness, { recursive: true }); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), config);
      const stateFile = path.join(harness, "sentinel-state.json");
      fs.writeFileSync(stateFile, JSON.stringify({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }));
      const log = path.join(dir, "calls");
      fs.writeFileSync(path.join(bin, "gh"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MARKER_CALLS"\nif [ "$1" = issue ]; then echo \'{"url":"https://github.com/org/board/issues/7","state":"CLOSED","labels":[{"name":"kj:done"}],"assignees":[]}\'; else echo "[]"; fi\n', { mode: 0o755 });
      const cli = fileURLToPath(new URL("../../src/cli.js", import.meta.url));
      const result = spawnSync(process.execPath, [cli, "sentinel", "board-gate", "--session", "s1", "--json"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MARKER_CALLS: log } });
      expect(result.status).toBe(2);
      expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).sessions.s1.pending_moves).toEqual([pending("HU-7", 70)]);
      expect(fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("issue view")) : []).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it.each([["org/board"], [undefined]])("checks the board repository %s", (boardRepo) => {
    const calls = [], pruned = [];
    const run = (_cmd, args) => {
      if (args[0] !== "issue") return "[]";
      calls.push(args);
      const isBoard = args.includes("-R") && args[args.indexOf("-R") + 1] === "org/board";
      return JSON.stringify({ url: `https://github.com/org/board/${isBoard ? "issues" : "pull"}/7`, state: "OPEN", labels: [], assignees: [] });
    };
    const result = boardGate({ boardRepo, sessionId: "s1", localCards: [], deps: {
      readState: () => ({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }), run,
      prune: (sid, ids) => pruned.push([sid, ids]),
    } });
    expect(calls).toHaveLength(1);
    if (boardRepo) {
      expect(calls.every((args) => args.includes("-R") && args[args.indexOf("-R") + 1] === boardRepo)).toBe(true);
      expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]);
      expect(pruned).toEqual([]);
    } else {
      expect(calls[0]).not.toContain("-R");
      expect(pruned).toEqual([["s1", ["HU-7"]]]);
    }
  });
  it("passes the configured board repository through sentinel board-gate", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-board-repo-"));
    try {
      const harness = path.join(dir, ".karajan", "harness"), bin = path.join(dir, "bin");
      fs.mkdirSync(harness, { recursive: true }); fs.mkdirSync(bin);
      fs.writeFileSync(path.join(dir, ".karajan", "board.yml"), "backend: github\nrepo: org/board\n");
      fs.writeFileSync(path.join(harness, "sentinel-state.json"), JSON.stringify({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }));
      const log = path.join(dir, "calls");
      fs.writeFileSync(path.join(bin, "gh"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$MARKER_CALLS"\nif [ "$1" = issue ]; then echo \'{"url":"https://github.com/org/board/issues/7","state":"OPEN","labels":[],"assignees":[]}\'; else echo "[]"; fi\n', { mode: 0o755 });
      const cli = fileURLToPath(new URL("../../src/cli.js", import.meta.url));
      const result = spawnSync(process.execPath, [cli, "sentinel", "board-gate", "--session", "s1", "--json"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MARKER_CALLS: log } });
      expect(result.status).toBe(2);
      expect(fs.readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("issue view"))).toEqual([expect.stringMatching(/(?:^| )-R org\/board(?: |$)/)]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it.each([[[]], [["HU-7-B"]]])("prunes split pending HU-7-A when local cards are %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, localCards);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7-A"]]]);
  });
  it.each([[["HU-7-A"]], [["HU-7"]], [["HU-0007"]], [null]])("keeps split pending HU-7-A when local cards are %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, localCards);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7-A"]); expect(pruned).toEqual([]);
  });
  it("keeps a split card when its parent issue is closed and done", () => {
    const issue = { url: "https://github.com/example/repo/issues/7", state: "CLOSED", labels: [{ name: "kj:done" }], assignees: [] };
    const { result, pruned } = gate([pending("HU-7-A", 70)], false, [], issue);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7-A"]); expect(pruned).toEqual([]);
  });
  it("keeps a pull request pending when localCards is omitted", () => {
    const pruned = [];
    const run = (_cmd, args) => args[0] === "issue" ? JSON.stringify({ url: "https://github.com/example/repo/pull/7", state: "MERGED", labels: [], assignees: [] }) : "[]";
    const result = boardGate({ sessionId: "s1", deps: { readState: () => ({ sessions: { s1: { pending_moves: [pending("HU-7", 70)] } } }), run, prune: (sid, ids) => pruned.push([sid, ids]) } });
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
  it.each([[["HU-7"]], [["hu-7"]], [["HU-0007"]], [null]])("keeps a possible local card with localCards %s", (localCards) => {
    const { result, pruned } = gate([pending("HU-7", 70)], false, localCards);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
  it("prunes the pull request when local plans hold a different card", () => {
    const { result, pruned } = gate([pending("HU-7", 70)], false, ["HU-9"]);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
  });
  it("prunes a pull request mistaken for a card and explains why", () => {
    const { result, pruned } = gate([pending("HU-7", 70)]);
    expect(result.blocking).toEqual([]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
    expect(JSON.stringify(result)).toMatch(/HU-7/i); expect(JSON.stringify(result)).toMatch(/pull request/i);
  });
  it("still blocks a real card beside the pull request", () => {
    const { result, pruned } = gate([pending("HU-7", 70), pending("HU-8", 80)]);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-8"]); expect(pruned).toEqual([["s1", ["HU-7"]]]);
  });
  it("retains the pending when GitHub cannot classify it", () => {
    const { result, pruned } = gate([pending("HU-7", 70)], true);
    expect(result.blocking.map((p) => p.card)).toEqual(["HU-7"]); expect(pruned).toEqual([]);
  });
});
