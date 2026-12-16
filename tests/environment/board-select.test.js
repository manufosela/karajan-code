// KJC-TSK-0709 — never hu-board silently when alternatives are reachable:
// env install detects boards, asks in interactive installs, PERSISTS the
// choice, and in headless runs names the default and how to change it.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectAvailableBoards } from "../../src/environment/board-access.js";
import { pickStateBackend } from "../../src/environment/board-select.js";

let dir, home;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-bsel-prj-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-bsel-home-"));
  // Isolate the GLOBAL kj config: the developer's real one may declare a
  // state_backend, and "declared" must come from files under test only.
  process.env.KARAJAN_HOME = path.join(home, "karajan-home");
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { "planning-game-personal": { command: "pg" } } }));
});
afterEach(() => {
  delete process.env.KARAJAN_HOME;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const quiet = { info() {} };

describe("detectAvailableBoards", () => {
  it("never offers the Planning Game, even with its MCP configured", () => {
    const boards = detectAvailableBoards({ projectDir: dir, home, env: {} });
    expect(boards.map((b) => b.value)).toEqual(["hu-board"]);
  });

  it("lists a reachable Linear first and recommended, then the HU Board as fallback", () => {
    const boards = detectAvailableBoards({ projectDir: dir, home, env: { LINEAR_API_KEY: "x", TRELLO_TOKEN: "t" } });
    expect(boards.map((b) => b.value)).toEqual(["external:linear", "hu-board", "external:trello"]);
    expect(boards[0].label).toBe("Linear (recommended, token LINEAR_API_KEY)");
    expect(boards[1].label).toMatch(/without Linear/);
  });

  it("detects Linear through its MCP too", () => {
    fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { linear: {} } }));
    const [first] = detectAvailableBoards({ projectDir: dir, home, env: {} });
    expect(first).toEqual({ value: "external:linear", label: "Linear (recommended, MCP detected)" });
  });
});

describe("pickStateBackend", () => {
  it("a state_backend declared in the project config FILE never asks (the merged default cannot count)", async () => {
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "kj.config.yml"), "state_backend: planning-game\n");
    const res = await pickStateBackend({ projectDir: dir, home, logger: quiet });
    expect(res).toMatchObject({ backend: "planning-game", source: "declared" });
  });

  it("interactive: asks, returns the choice and PERSISTS it to kj.config.yml", async () => {
    const wizard = { select: async () => "hu-board" };
    const res = await pickStateBackend({ projectDir: dir, home, env: { LINEAR_API_KEY: "x" }, wizard, isTTY: true, logger: quiet });
    expect(res).toMatchObject({ backend: "hu-board", source: "chosen" });
    const yml = fs.readFileSync(path.join(dir, ".karajan", "kj.config.yml"), "utf8");
    expect(yml).toMatch(/state_backend:\s*hu-board/);
  });

  it("interactive external choice persists board.name too", async () => {
    const wizard = { select: async (_q, opts) => opts.find((o) => o.value === "external:linear").value };
    const res = await pickStateBackend({ projectDir: dir, home, env: { LINEAR_API_KEY: "x" }, wizard, isTTY: true, logger: quiet });
    expect(res).toMatchObject({ backend: "external", boardName: "linear" });
    const yml = fs.readFileSync(path.join(dir, ".karajan", "kj.config.yml"), "utf8");
    expect(yml).toMatch(/state_backend:\s*external/);
    expect(yml).toMatch(/name:\s*linear/);
  });

  it("headless with Linear: picks it, PERSISTS it, says so and how to switch", async () => {
    const lines = [];
    const res = await pickStateBackend({ projectDir: dir, home, env: { LINEAR_API_KEY: "x" }, logger: { info: (m) => lines.push(m) } });
    expect(res).toEqual({ backend: "external", boardName: "Linear", source: "default-linear" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Linear.*detected.*state_backend: hu-board/);
    expect(lines[0]).toMatch(/persisted in \.karajan\/kj\.config\.yml/);
    const configPath = path.join(dir, ".karajan", "kj.config.yml");
    expect(fs.existsSync(configPath)).toBe(true);
    const yml = fs.readFileSync(configPath, "utf8");
    expect(yml).toMatch(/state_backend:\s*external/);
    expect(yml).toMatch(/name:\s*Linear/);
    // The next invocation reads the same selection back, even with Linear no longer detected.
    const again = await pickStateBackend({ projectDir: dir, home, env: {}, logger: quiet });
    expect(again).toEqual({ backend: "external", boardName: "Linear", source: "declared" });
  });

  it("headless without Linear: falls back to hu-board, never hinting at planning-game", async () => {
    const lines = [];
    const res = await pickStateBackend({ projectDir: dir, home, env: { TRELLO_TOKEN: "t" }, logger: { info: (m) => lines.push(m) } });
    expect(res).toMatchObject({ backend: "hu-board", source: "default-informed" });
    expect(lines.join("\n")).toMatch(/state_backend: external.*board\.name/);
    expect(lines.join("\n")).not.toMatch(/planning[- ]game/i);
    expect(fs.existsSync(path.join(dir, ".karajan", "kj.config.yml"))).toBe(false);
  });

  it("only a Planning Game MCP configured: silent hu-board default, no noise", async () => {
    const lines = [];
    const res = await pickStateBackend({ projectDir: dir, home, env: {}, logger: { info: (m) => lines.push(m) } });
    expect(res).toMatchObject({ backend: "hu-board", source: "default" });
    expect(lines).toEqual([]);
  });
});
