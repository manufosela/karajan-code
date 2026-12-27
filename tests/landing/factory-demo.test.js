import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// HU-6218 (ADR 0052): the factory page replays HU-6215 as record-factory-demo.mjs
// recorded it, in main and bugfix-queue, with nothing personal in it.
const FACTORY = join(import.meta.dirname, "../../apps/landing/public/factory");
const PUBLIC = join(import.meta.dirname, "../../apps/landing/public");
const FILE = join(FACTORY, "demo-hu-6215.json");
const OLD_FILE = join(FACTORY, "demo-hu-3870.json");
const OLD_IMG = join(PUBLIC, "img/factory-hu-3870.jpg");
const TYPES = new Set(["card", "agent-activity", "sentinel-deny", "review-verdict", "method-check", "ledger-seal", "commit-gate"]);

const loadDemo = () => {
  const text = readFileSync(FILE, "utf8");
  return { text, demo: JSON.parse(text) };
};

describe("the factory demo", () => {
  it("replaces demo-hu-3870.json and factory-hu-3870.jpg with HU-6215 in main and bugfix-queue", () => {
    expect(existsSync(OLD_FILE)).toBe(false);
    expect(existsSync(OLD_IMG)).toBe(false);
    expect(existsSync(FILE)).toBe(true);
    const { demo } = loadDemo();
    expect(demo).toMatchObject({ task: "HU-6215", lanes: ["main", "bugfix-queue"] });
    expect(demo.title).toMatch(/RAG context/i);
    expect(Date.parse(demo.from)).toBeLessThan(Date.parse(demo.to));
    expect(demo.state.lanes.map((l) => l.lane)).toEqual(demo.lanes);
    const refs = readdirSync(PUBLIC, { recursive: true })
      .filter((f) => /\.(html|js|json|css|md|mdx)$/.test(f))
      .filter((f) => /demo-hu-3870|factory-hu-3870|HU-3870/.test(readFileSync(join(PUBLIC, f), "utf8")));
    expect(refs).toEqual([]);
  });

  it("holds the 212 recorded events of HU-6215's cycle in order and inside the window", () => {
    const { demo } = loadDemo();
    const times = demo.events.map((e) => Date.parse(e.at));
    expect(demo.events).toHaveLength(212);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    expect(times[0]).toBeGreaterThanOrEqual(Date.parse(demo.from));
    expect(times.at(-1)).toBeLessThanOrEqual(Date.parse(demo.to));
    for (const e of demo.events) {
      expect(TYPES.has(e.type), e.type).toBe(true);
      expect(demo.lanes).toContain(e.lane);
    }
    expect(demo.events.some((e) => e.type === "method-check" && e.piece === "tdd" && e.outcome === "pass")).toBe(true);
    expect(demo.events.some((e) => e.type === "agent-activity" && e.role === "coder" && e.agent === "claude")).toBe(true);
    expect(demo.events.some((e) => e.type === "agent-activity" && e.role === "reviewer" && e.agent === "codex")).toBe(true);
    expect(demo.events.some((e) => e.type === "agent-activity" && e.role === "solomon" && e.agent === "agy")).toBe(true);
    expect(demo.events.some((e) => e.type === "agent-activity" && e.role === "solomon" && e.agent === "opencode")).toBe(true);
    expect(demo.events.some((e) => e.type === "review-verdict" && e.verdict === "rejected")).toBe(true);
    expect(demo.events.some((e) => e.type === "review-verdict" && e.verdict === "approved")).toBe(true);
    expect(demo.events.some((e) => e.type === "commit-gate" && e.outcome === "pass")).toBe(true);
    expect(demo.events.some((e) => e.type === "card" && e.id === "HU-6215" && e.status === "done")).toBe(true);
  });

  it("keeps only the cards the scene draws at the start, with no skipped, failed or invented card", () => {
    const { demo } = loadDemo();
    const cards = demo.state.lanes.flatMap((l) => l.cards);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(36);
    expect(cards.every((c) => ["pending", "running", "done"].includes(c.status))).toBe(true);
    expect(cards.every((c) => typeof c.id === "string" && c.id.length > 0 && Date.parse(c.at) < Date.parse(demo.from))).toBe(true);
  });

  it("carries no user path, email, session id, pid, session name or command in any field", () => {
    const { text, demo } = loadDemo();
    expect(text).not.toMatch(/\/home\/|\/tmp\/|\/Users\/|[A-Z]:\\\\Users/);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text).not.toMatch(/"command"|"name"|"pid"/);
    const ids = demo.events.filter((e) => e.type === "agent-activity" && e.id !== null).map((e) => e.id);
    const sids = [
      ...demo.events.filter((e) => e.sid !== undefined).map((e) => e.sid),
      ...demo.state.lanes.map((l) => l.denial?.sid).filter((v) => v !== undefined),
    ];
    expect(ids.length).toBeGreaterThan(0);
    expect(sids.length).toBeGreaterThan(0);
    expect([...ids, ...sids].every((id) => /^session-\d+$/.test(id))).toBe(true);
  });
});
