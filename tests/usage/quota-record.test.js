// KJC-TSK-1840 (the maintainer, 2026-11-28: the quota "del proveedor, nada más"): claude reports its
// own quota windows in a rate_limit_event of its stream; kj keeps the last one it saw so the board can
// show claude's percentages, as it does codex's from its session logs. Only the provider's figures.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { keepQuota, rateLimitOf } from "../../src/agents/claude-agent.js";
import { readQuota, recordQuota } from "../../src/usage/quota-record.js";

// The shape of a real event, captured from `claude -p --output-format stream-json` on 2026-11-29.
const info = (five, week) => ({
  status: "allowed", resetsAt: 1795921800, rateLimitType: "five_hour",
  unifiedWindows: { five_hour: { utilization: five, resetsAt: 1795921800, status: "allowed" }, seven_day: { utilization: week, resetsAt: 1796223600, status: "allowed" } },
});
const event = (i) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: i, session_id: "s" });

let home;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-quota-")); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe("claude's quota as it reports it", () => {
  it("takes the last rate_limit_info of a run's NDJSON output, and none without one", () => {
    const raw = [event(info(0.1, 0.4)), JSON.stringify({ type: "assistant" }), event(info(0.16, 0.49)), JSON.stringify({ type: "result" })].join("\n");
    expect(rateLimitOf(raw)).toEqual(info(0.16, 0.49));
    expect(rateLimitOf(JSON.stringify([{ type: "rate_limit_event", rate_limit_info: info(0.2, 0.5) }]))).toEqual(info(0.2, 0.5));
    expect(rateLimitOf(JSON.stringify({ type: "result" }))).toBeNull();
    expect(rateLimitOf("")).toBeNull();
  });

  // #5101 (codex): keeping it is best effort, but a failed write is said, never silent.
  it("warns, naming the write that failed, when the report cannot be kept, and does not throw", () => {
    const warned = [];
    const raw = event(info(0.16, 0.49));
    expect(() => keepQuota(raw, { record: () => { throw new Error("EACCES"); }, warn: (m) => warned.push(m) })).not.toThrow();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/quota/i);
    expect(warned[0]).toMatch(/EACCES/);
    keepQuota(JSON.stringify({ type: "result" }), { record: () => { throw new Error("never"); }, warn: (m) => warned.push(m) });
    expect(warned).toHaveLength(1);
  });

  it("keeps the last report per provider under the karajan home, owner only, and reads it back", () => {
    const now = new Date("2026-11-29T01:00:00Z");
    recordQuota("claude", info(0.16, 0.49), { home, now });
    const file = path.join(home, "quota", "claude.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(readQuota("claude", { home })).toEqual({ at: now.toISOString(), info: info(0.16, 0.49) });
    recordQuota("claude", info(0.2, 0.5), { home, now });
    expect(readQuota("claude", { home }).info).toEqual(info(0.2, 0.5));
    expect(readQuota("codex", { home })).toBeNull();
  });
});
