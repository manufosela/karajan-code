// KJL-TSK-0161 (ADR 0052): the replay shortens the recorded waits and shifts the state's dates.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HOLD_MS, MAX_WAIT_MS, asNow, shifted, timeline } from "../../apps/landing/public/factory/replay-timeline.js";

const ev = (at) => ({ at, kind: "x" });
const T0 = "2026-11-11T10:00:00.000Z";

describe("timeline", () => {
  it("caps a long gap at MAX_WAIT_MS (under 1s), keeps a short one, first at 0, order kept", () => {
    expect(MAX_WAIT_MS).toBeLessThanOrEqual(1000);
    const events = [ev(T0), ev("2026-11-11T10:00:00.200Z"), ev("2026-11-11T11:00:00.000Z")];
    const result = timeline(events);
    expect(result.map((r) => r.ms)).toEqual([0, 200, 200 + MAX_WAIT_MS]);
    expect(result.map((r) => r.event)).toEqual(events);
  });
  it("holds for HOLD_MS (longer than MAX_WAIT_MS, capped by the real gap) after verdicts, Solomon rulings and commits", () => {
    expect(HOLD_MS).toBeGreaterThan(MAX_WAIT_MS);
    const cases = [
      { at: T0, type: "review-verdict", verdict: "rejected" },
      { at: T0, type: "review-verdict", verdict: "approved" },
      { at: T0, type: "agent-activity", role: "solomon", phase: "end" },
      { at: T0, type: "commit-gate", outcome: "pass" },
    ];
    const shortGap = Math.floor(HOLD_MS / 2);
    const shortAt = new Date(Date.parse(T0) + shortGap).toISOString();
    for (const first of cases) {
      const longResult = timeline([first, ev("2026-11-11T10:05:00.000Z")]);
      expect(longResult[1].ms).toBe(HOLD_MS);
      const shortResult = timeline([first, ev(shortAt)]);
      expect(shortResult[1].ms).toBe(shortGap);
    }
  });
  it("returns [] for no events and honours a custom maxWait", () => {
    expect(timeline([])).toEqual([]);
    expect(timeline([ev(T0), ev("2026-11-11T10:05:00.000Z")], 100)[1].ms).toBe(100);
  });
  it("plays HU-6215 in around two minutes without dropping or reordering events", () => {
    const path = new URL("../../apps/landing/public/factory/demo-hu-6215.json", import.meta.url);
    const demo = JSON.parse(readFileSync(path, "utf8"));
    const result = timeline(demo.events);
    expect(result.map((r) => r.event)).toEqual(demo.events);
    expect(result.at(-1).ms).toBeGreaterThanOrEqual(90_000);
    expect(result.at(-1).ms).toBeLessThanOrEqual(150_000);
  });
});

describe("asNow", () => {
  it("sets the time without touching the original", () => {
    const original = ev(T0);
    expect(asNow(original, Date.parse("2026-11-12T00:00:00.000Z")).at).toBe("2026-11-12T00:00:00.000Z");
    expect(original.at).toBe(T0);
  });
});

describe("shifted", () => {
  it("moves nested at, leaves other strings and null alone, does not mutate", () => {
    const state = { lanes: [{ cards: [{ at: T0, title: T0 }] }], checks: { tdd: { at: T0 } }, seal: null, denial: { at: null } };
    const copy = structuredClone(state);
    const out = shifted(state, 1000);
    expect(out.lanes[0].cards[0].at).toBe("2026-11-11T10:00:01.000Z");
    expect(out.checks.tdd.at).toBe("2026-11-11T10:00:01.000Z");
    expect(out.lanes[0].cards[0].title).toBe(T0);
    expect(out.seal).toBeNull();
    expect(out.denial.at).toBeNull();
    expect(state).toEqual(copy);
  });
});
