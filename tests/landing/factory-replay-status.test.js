// HU-5973: the factory replay writes each status line as the board does — a string as its text,
// and a status entry with its text, its tone class and the newest class (never "[object Object]").
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { copyStage } from "../../apps/landing/scripts/copy-stage.mjs";

// The repo installs no three: resolve bare `three` to the stage's own bundle with a headless renderer.
vi.mock("three", async () => {
  const mod = await import("../../packages/hu-board/public/stage/three-stage.min.js");
  class WebGLRenderer {
    constructor() {
      this.toneMapping = 0;
      this.shadowMap = {};
    }
    setPixelRatio() {}
    setSize() {}
    render() {}
  }
  return { ...mod, WebGLRenderer };
});

const BOARD = fileURLToPath(new URL("../../packages/hu-board/public/", import.meta.url));
const FACTORY = fileURLToPath(new URL("../../apps/landing/public/factory/", import.meta.url));
const DEMO_PATH = join(FACTORY, "demo-hu-3870.json");

let workDir = "";
let stageDir = "";
let runId = 0;

const createPen = () => new Proxy(
  {
    measureText: () => ({ width: 0 }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
  },
  { get: (t, k) => t[k] ?? (() => {}), set: () => true },
);

const createFakeElement = (tag, { webgl2 = true } = {}) => {
  let text = "";
  let classes = [];
  const el = {
    tagName: tag.toUpperCase(),
    width: 0,
    height: 0,
    hidden: false,
    dateTime: "",
    style: {},
    dataset: {},
    children: [],
    get textContent() { return text; },
    set textContent(value) { text = value == null ? "" : String(value); },
    get className() { return classes.join(" "); },
    set className(value) { classes = String(value ?? "").trim().split(/\s+/).filter(Boolean); },
    classList: {
      add: (...names) => { for (const name of names) if (name && !classes.includes(name)) classes.push(name); },
      remove: (...names) => { classes = classes.filter((c) => !names.includes(c)); },
      toggle: (name, force) => {
        const has = classes.includes(name);
        const on = force === undefined ? !has : Boolean(force);
        if (on && !has) classes.push(name);
        if (!on && has) classes = classes.filter((c) => c !== name);
        return on;
      },
      contains: (name) => classes.includes(name),
    },
    setAttribute(name, value) { if (name === "class") this.className = value; },
    replaceChildren(...nodes) { this.children = nodes; },
    append(...nodes) { this.children.push(...nodes); },
    addEventListener() {},
    removeEventListener() {},
    getContext(type) { return type === "webgl2" ? (webgl2 ? {} : null) : createPen(); },
  };
  return el;
};

const classTokens = (li) => li.className.trim().split(/\s+/).filter(Boolean);

async function runReplay({ demo = null, webgl2 = true, still = false } = {}) {
  vi.resetModules();
  const byId = new Map([
    ["stage", createFakeElement("canvas", { webgl2 })],
    ["stage-status", createFakeElement("ul", { webgl2 })],
    ["stage-loading", createFakeElement("output", { webgl2 })],
    ["factory-clock", createFakeElement("time", { webgl2 })],
    ["factory-play", createFakeElement("button", { webgl2 })],
    ["factory-restart", createFakeElement("button", { webgl2 })],
    ["stage-counts", createFakeElement("div", { webgl2 })],
  ]);
  const document = {
    head: createFakeElement("head", { webgl2 }),
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => createFakeElement(tag, { webgl2 }),
  };

  vi.stubGlobal("document", document);
  vi.stubGlobal("matchMedia", () => ({ matches: still }));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 720);
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("location", { hash: "", reload() {} });
  vi.stubGlobal("fetch", async (url) => {
    const href = String(url);
    if (href.endsWith("stage.json")) return { ok: true, json: async () => ({ dir: stageDir }) };
    if (href.endsWith("demo-hu-3870.json")) return { ok: true, json: async () => demo };
    throw new Error(`Unexpected fetch in replay test: ${href}`);
  });

  runId += 1;
  await import(`${pathToFileURL(join(workDir, "replay.js")).href}?run=${runId}`);
  return { status: byId.get("stage-status") };
}

describe("factory replay status list (HU-5973)", () => {
  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "kj-factory-status-"));
    stageDir = copyStage({ board: BOARD, to: workDir }).dir;
    for (const file of readdirSync(FACTORY).filter((f) => f.endsWith(".js") && f !== "three-stage.min.js")) {
      cpSync(join(FACTORY, file), join(workDir, file));
    }
  });

  afterAll(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("writes a string status line as plain text without tone or newest classes", async () => {
    vi.useFakeTimers();
    const { status: noWebgl } = await runReplay({ webgl2: false });
    expect(noWebgl.children.map((li) => ({ text: li.textContent, classes: classTokens(li) }))).toEqual([
      { text: "This browser has no WebGL2, so the 3D scene cannot be drawn.", classes: [] },
    ]);

    const emptyDemo = {
      task: "HU-0",
      from: "2026-11-11T10:50:00.000Z",
      to: "2026-11-11T10:55:00.000Z",
      lanes: ["main"],
      state: { lanes: [{ lane: "main", cards: [], working: [] }] },
      events: [],
    };
    const { status: atRest } = await runReplay({ demo: emptyDemo, still: true });
    expect(atRest.children.map((li) => ({ text: li.textContent, classes: classTokens(li) }))).toEqual([
      { text: "Nothing has happened in this task yet: the stage is at rest.", classes: [] },
    ]);
  });

  it("writes each status entry with its text, its tone class and stage-newest only on the newest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T11:00:00.000Z"));
    const demo = {
      task: "HU-5973",
      from: "2026-11-11T10:50:00.000Z",
      to: "2026-11-11T10:55:00.000Z",
      lanes: ["main"],
      state: {
        lanes: [{
          lane: "main",
          working: [{ agent: "claude", role: "host", tool: "Edit" }],
          denial: { lane: "main", type: "sentinel-deny", at: "2026-11-11T10:40:00.000Z", tool: "Bash" },
          cards: [{ id: "HU-1", status: "running", lane: "main", at: "2026-11-11T10:30:00.000Z" }],
        }],
      },
      events: [
        { lane: "main", type: "review-verdict", at: "2026-11-11T10:55:00.000Z", verdict: "approved", reviewer: "MARKER_REVIEWER_HU5973", host: "claude" },
      ],
    };

    const { status } = await runReplay({ demo, still: false });
    const items = status.children.map((li) => ({ text: li.textContent, classes: classTokens(li) }));

    expect(items).toHaveLength(4);
    expect(items.every((item) => !item.text.includes("[object Object]"))).toBe(true);
    expect(items[0].text).toBe("At work: claude working (Edit)");
    expect(items[0].classes).toEqual(["stage-tone-live"]);
    expect(items[1].text).toMatch(/^Review: approved by MARKER_REVIEWER_HU5973,/);
    expect(items[1].classes).toEqual(["stage-tone-pass", "stage-newest"]);
    expect(items[2].text).toMatch(/^Sentinel: last denial .+ \(Bash\)$/);
    expect(items[2].classes).toEqual(["stage-tone-refuse"]);
    expect(items[3].text).toMatch(/^Board: /);
    expect(items[3].classes).toEqual(["stage-tone-info"]);
  });

  it("writes a waiting host with stage-tone-wait and a newest refused entry with stage-tone-refuse and stage-newest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T11:00:00.000Z"));
    const demo = {
      task: "HU-5973",
      from: "2026-11-11T10:50:00.000Z",
      to: "2026-11-11T10:55:00.000Z",
      lanes: ["main"],
      state: {
        lanes: [{
          lane: "main",
          working: [{ agent: "claude", role: "host", waiting: "person" }],
          verdict: { lane: "main", type: "review-verdict", at: "2026-11-11T10:40:00.000Z", verdict: "approved", reviewer: "codex" },
          cards: [],
        }],
      },
      events: [
        { lane: "main", type: "sentinel-deny", at: "2026-11-11T10:55:00.000Z", tool: "MARKER_TOOL_HU5973" },
      ],
    };

    const { status } = await runReplay({ demo, still: false });
    const items = status.children.map((li) => ({ text: li.textContent, classes: classTokens(li) }));

    expect(items).toHaveLength(3);
    expect(items[0].text).toMatch(/^At work: claude /);
    expect(items[0].classes).toEqual(["stage-tone-wait"]);
    expect(items[1].text).toMatch(/^Sentinel: last denial .+ \(MARKER_TOOL_HU5973\)$/);
    expect(items[1].classes).toEqual(["stage-tone-refuse", "stage-newest"]);
    expect(items[2].text).toMatch(/^Review: approved by codex,/);
    expect(items[2].classes).toEqual(["stage-tone-pass"]);
  });

  it("replays HU-3870 without showing [object Object] in the status list", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T11:00:00.000Z"));
    const demo = JSON.parse(readFileSync(DEMO_PATH, "utf8"));

    const { status } = await runReplay({ demo, still: false });
    vi.advanceTimersByTime(15000);
    const items = status.children.map((li) => ({ text: li.textContent, classes: classTokens(li) }));

    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.text.length > 0 && !item.text.includes("[object Object]"))).toBe(true);
    expect(items.every((item) => item.classes.some((c) => /^stage-tone-(live|pass|refuse|wait|info)$/.test(c)))).toBe(true);
    expect(items.filter((item) => item.classes.includes("stage-newest"))).toHaveLength(1);
  });
});
