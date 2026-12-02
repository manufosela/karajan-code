// MGL-A (KJC-TSK-0808, epic KJC-PCS-0084) — `kj go`: the muggle launcher.
// One command: detect agents, ask AT MOST one question, prepare the project
// silently, open the board, and hand the person a conversation that already
// knows the method. Everything injectable — no real processes in tests.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { goCommand, detectMaggleAgents, defaultBoard } from "../../src/commands/go.js";
import { boardUrl } from "../../src/commands/board.js";

describe("detectMaggleAgents", () => {
  it("installed × authenticated from cheap local checks — no process is spawned for auth", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-go-home-"));
    try {
      fs.writeFileSync(path.join(home, ".claude.json"), "{}");
      const out = await detectMaggleAgents({ home, env: {}, checkBin: async (name) => ({ ok: name === "claude" }) });
      const claude = out.find((a) => a.name === "claude");
      const codex = out.find((a) => a.name === "codex");
      expect(claude).toMatchObject({ installed: true, authenticated: true });
      expect(codex).toMatchObject({ installed: false, authenticated: false });
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  // KJC-TSK-1344: claude-tribbu runs with CLAUDE_CONFIG_DIR, and its session lives there.
  it("claude's session is looked for in CLAUDE_CONFIG_DIR when it is set", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-go-cfgdir-"));
    try {
      const cfg = path.join(home, ".claude-work");
      fs.mkdirSync(cfg);
      fs.writeFileSync(path.join(cfg, ".credentials.json"), "{}");
      const checkBin = async () => ({ ok: true });
      const claudeOf = async (env) => (await detectMaggleAgents({ home, env, checkBin })).find((a) => a.name === "claude");
      expect((await claudeOf({ CLAUDE_CONFIG_DIR: cfg })).authenticated).toBe(true);
      expect((await claudeOf({})).authenticated).toBe(false);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
});

let dir;
const logger = () => ({
  info: vi.fn(), warn: vi.fn(), error: vi.fn(),
  all: function () { return [...this.info.mock.calls, ...this.warn.mock.calls, ...this.error.mock.calls].flat().join("\n"); },
});
const agent = (name, over = {}) => ({ name, label: name, installed: true, authenticated: true, install: `npm install -g ${name}-cli`, login: `${name} login`, ...over });
const run = (over = {}) => {
  const deps = {
    detect: async () => [agent("claude"), agent("codex")],
    ask: vi.fn(async () => "claude"),
    // BOOT-A step 3: the door delegates the whole sequence to kj bootstrap.
    bootstrap: vi.fn(async () => ({ ok: true, pending: null, steps: [] })),
    board: vi.fn(async () => {}),
    launch: vi.fn(async () => 0),
    ...over.deps,
  };
  return goCommand({ config: { projectDir: dir, ...over.config }, logger: over.logger ?? logger(), flags: over.flags ?? {}, deps }).then((code) => ({ code, deps }));
};

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-go-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("kj go", () => {
  it("two ready agents: exactly ONE question, and the answer picks the session", async () => {
    const { code, deps } = await run();
    expect(code).toBe(0);
    expect(deps.ask).toHaveBeenCalledOnce();
    expect(deps.launch.mock.calls[0][0].name).toBe("claude");
  });
  it("one ready agent: zero questions — it is used and said", async () => {
    const log = logger();
    const { deps } = await run({ logger: log, deps: { detect: async () => [agent("codex"), agent("claude", { installed: false, authenticated: false })] } });
    expect(deps.ask).not.toHaveBeenCalled();
    expect(deps.launch.mock.calls[0][0].name).toBe("codex");
    expect(log.all()).toMatch(/codex/i);
  });
  it("no agent, or no login: never an error dump — the exact install/login commands and the honest note that the account is theirs", async () => {
    const none = logger();
    const r1 = await run({ logger: none, deps: { detect: async () => [agent("claude", { installed: false, authenticated: false }), agent("codex", { installed: false, authenticated: false })] } });
    expect(r1.code).toBe(1);
    expect(r1.deps.launch).not.toHaveBeenCalled();
    expect(none.all()).toMatch(/npm install -g claude-cli/);
    expect(none.all()).toMatch(/cuenta/i); // la cuenta y el login son suyos
    const noAuth = logger();
    const r2 = await run({ logger: noAuth, deps: { detect: async () => [agent("claude", { authenticated: false })] } });
    expect(r2.code).toBe(1);
    expect(noAuth.all()).toMatch(/claude login/);
  });
  it("an unprepared project is prepared silently; a prepared one is NEVER re-asked", async () => {
    const first = await run({ deps: { detect: async () => [agent("claude")] } });
    expect(first.deps.bootstrap).toHaveBeenCalledOnce();
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "review-gate"), "x");
    const second = await run({ deps: { detect: async () => [agent("claude")] } });
    expect(second.deps.bootstrap).not.toHaveBeenCalled();
  });
  it.each([[{}, 0], [{ aiTrash: false }, 0], [{ aiTrash: true }, 1]])("ai-trash is opt-in: with %o it is installed %i time(s) (HU-5206)", async (flags, times) => {
    const { deps } = await run({ flags, deps: { installAiTrash: vi.fn() } });
    expect(deps.installAiTrash).toHaveBeenCalledTimes(times);
  });
  // KJC-BUG-0191 (an empty directory is a valid start) now lives where the
  // repository is actually created: tests/commands/bootstrap.test.js asserts it
  // against the real thing. Here what matters is that this door delegates.

  // BOOT-A step 3 (KJC-TSK-0857): kj go no longer wires the sequence itself.
  // The order lives in one place, kj bootstrap, so the muggle door and the
  // technical door cannot drift apart.
  it("delegates the preparation to kj bootstrap", async () => {
    const out = await run({ deps: { detect: async () => [agent("claude")] } });
    expect(out.deps.bootstrap).toHaveBeenCalledOnce();
    expect(out.deps.bootstrap.mock.calls[0][0].config.projectDir).toBe(dir);
    expect(out.deps.launch).toHaveBeenCalledOnce();
  });

  it("a preparation that needs the person's hands stops in plain language, and never launches", async () => {
    const out = await run({ deps: { detect: async () => [agent("claude")], prepare: vi.fn(async () => ({ exitCode: 3 })) } });
    expect(out.code).toBe(1);
    expect(out.deps.launch).not.toHaveBeenCalled();
  });

  it("the board opens alongside — unless the project turned it off (hu_board.enabled false is respected)", async () => {
    const on = await run({ deps: { detect: async () => [agent("claude")] } });
    expect(on.deps.board).toHaveBeenCalledOnce();
    const off = await run({ config: { hu_board: { enabled: false } }, deps: { detect: async () => [agent("claude")] } });
    expect(off.deps.board).not.toHaveBeenCalled();
  });
  it("the launcher gets a non-empty prompt in plain language — the session is born knowing whom it talks to", async () => {
    const { deps } = await run({ deps: { detect: async () => [agent("claude")] } });
    const prompt = deps.launch.mock.calls[0][1];
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(100);
    expect(prompt).toMatch(/llano/i);
  });
  it("a board failure never stops the launch — said, not fatal", async () => {
    const log = logger();
    const { code, deps } = await run({ logger: log, deps: { detect: async () => [agent("claude")], board: vi.fn(async () => { throw new Error("port busy"); }) } });
    expect(code).toBe(0);
    expect(deps.launch).toHaveBeenCalledOnce();
    expect(log.all()).toMatch(/port busy/);
  });
  // MGL-C (KJC-TSK-0810): the board kj go opens speaks plain language —
  // the open action carries /?maggle=1 so the frontend switches vocabulary.
  it("the board opens in maggle mode: the open action carries /?maggle=1", async () => {
    const calls = [];
    await defaultBoard({ config: {}, logger: logger(), runBoard: async (opts) => { calls.push(opts); } });
    const open = calls.find((c) => c.action === "open");
    expect(open.path).toBe("/?maggle=1");
  });
  it("boardUrl appends the path and rejects one that does not start with /", () => {
    expect(boardUrl(4000, "/?maggle=1")).toBe("http://localhost:4000/?maggle=1");
    expect(boardUrl(4000)).toBe("http://localhost:4000");
    expect(() => boardUrl(4000, "maggle=1")).toThrow(/must start/);
  });
  // MGL-E (KJC-TSK-0816, ADR 0008): --window = la conversación vive EN el
  // board; la fase 1 (terminal + board) sigue siendo el default.
  it("--window: no se lanza terminal, el board abre con window=1 y el pty hereda cwd, agente y prompt por env", async () => {
    const calls = [];
    const { deps } = await run({
      flags: { window: true },
      deps: {
        detect: async () => [agent("claude")],
        board: vi.fn(async ({ openPath }) => { calls.push(openPath); }),
      },
    });
    expect(deps.launch).not.toHaveBeenCalled();
    expect(calls[0]).toContain("window=1");
    expect(process.env.HU_BOARD_TERMINAL_CWD).toBe(dir);
    expect(process.env.HU_BOARD_TERMINAL_AGENT).toBe("claude");
    expect(process.env.HU_BOARD_TERMINAL_PROMPT).toMatch(/llano/i);
    delete process.env.HU_BOARD_TERMINAL_CWD;
    delete process.env.HU_BOARD_TERMINAL_AGENT;
    delete process.env.HU_BOARD_TERMINAL_PROMPT;
  });
  it("defaultBoard honra openPath", async () => {
    const calls = [];
    await defaultBoard({ config: {}, logger: logger(), runBoard: async (opts) => { calls.push(opts); }, openPath: "/?maggle=1&window=1" });
    const open = calls.find((c) => c.action === "open");
    expect(open.path).toBe("/?maggle=1&window=1");
  });
});

// HU-5267: stop really stops, the options are shown, and nothing falls back in silence.
describe("kj go agent question", () => {
  const answers = (...list) => vi.fn(async () => list.shift() ?? null);
  const twoAgents = async () => [agent("claude", { label: "Claude Code" }), agent("codex", { label: "Codex" })];
  it("stop ends with exit 0, no board and no agent started", async () => {
    const log = logger();
    const { code, deps } = await run({ logger: log, deps: { detect: twoAgents, ask: answers(null) } });
    expect(code).toBe(0);
    expect(deps.board).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
    expect(deps.bootstrap).not.toHaveBeenCalled();
    expect(log.all()).toMatch(/No se ha arrancado nada\. Cuando quieras, vuelve a escribir: kj go/);
  });
  it("a number or a name in any case chooses", async () => {
    const byNumber = await run({ deps: { detect: twoAgents, ask: answers("2") } });
    expect(byNumber.deps.launch.mock.calls[0][0].name).toBe("codex");
    const byName = await run({ deps: { detect: twoAgents, ask: answers(" CODEX ") } });
    expect(byName.deps.launch.mock.calls[0][0].name).toBe("codex");
  });
  it("garbage then a number asks again and chooses", async () => {
    const { deps } = await run({ deps: { detect: twoAgents, ask: answers("banana", "2") } });
    expect(deps.ask).toHaveBeenCalledTimes(2);
    expect(deps.launch.mock.calls[0][0].name).toBe("codex");
  });
  it("three garbage answers end as with stop", async () => {
    const { code, deps } = await run({ deps: { detect: twoAgents, ask: answers("a", "b", "c", "1") } });
    expect(code).toBe(0);
    expect(deps.ask).toHaveBeenCalledTimes(3);
    expect(deps.launch).not.toHaveBeenCalled();
  });
  it("Enter alone takes the first ready agent, and the prompt says so", async () => {
    const { deps } = await run({ deps: { detect: twoAgents, ask: answers("") } });
    expect(deps.launch.mock.calls[0][0].name).toBe("claude");
    const [question, context] = deps.ask.mock.calls[0];
    expect(question).toMatch(/Enter.*Claude Code/);
    expect(context.defaultAnswer).toBe("claude");
  });
  it("the asked question and its context carry the numbered options", async () => {
    const { deps } = await run({ deps: { detect: twoAgents, ask: answers("1") } });
    const [question, context] = deps.ask.mock.calls[0];
    expect(question).toMatch(/^1\. Claude Code$/m);
    expect(question).toMatch(/^2\. Codex$/m);
    expect(context.options).toEqual(["1. Claude Code", "2. Codex"]);
    expect(context.detail).toEqual({ options: ["1. Claude Code", "2. Codex"] });
  });
});
