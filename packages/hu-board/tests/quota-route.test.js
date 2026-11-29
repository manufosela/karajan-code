// KJC-TSK-1840 (the maintainer, 2026-11-28: "1 del proveedor, nada más, y enseñar el gasto de la
// semana y mes si no"): each agent's quota as its provider reports it; for an agent whose provider
// reports none, the week's and the month's spend from kj's usage record. Never a guessed percentage.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appendUsage } from "../../../src/usage/record.js";
import { quotaReport } from "../src/quota.js";
import quotaRoutes from "../src/routes/quota.js";

const NOW = new Date("2026-11-28T12:00:00Z");
const codexWeek = { agent: "codex", window: "week", usedPercent: 12, resetsAt: 1_800_000_000 };
const call = (provider, ts, costUsd = null) => ({ ts, provider, role: "coder", costUsd });

describe("quotaReport", () => {
  it("gives an agent its provider's readings, and nothing else", () => {
    const report = quotaReport({ readings: [codexWeek], calls: [call("codex", "2026-11-27T10:00:00Z")], now: NOW });
    expect(report).toEqual([{ agent: "codex", readings: [codexWeek] }]);
  });

  it("gives an agent with no readings the week's and the month's spend, cost null when none was reported", () => {
    const calls = [
      call("claude", "2026-11-27T10:00:00Z", 0.5),
      call("claude", "2026-11-25T10:00:00Z", 0.25),
      call("claude", "2026-11-03T10:00:00Z", 1),
      call("claude", "2026-10-30T10:00:00Z", 9), // last month: neither
      call("agy", "2026-11-26T10:00:00Z"),
    ];
    const report = quotaReport({ readings: [], calls, now: NOW });
    expect(report).toEqual([
      { agent: "agy", spend: { week: { calls: 1, costUsd: null }, month: { calls: 1, costUsd: null } } },
      { agent: "claude", spend: { week: { calls: 2, costUsd: 0.75 }, month: { calls: 3, costUsd: 1.75 } } },
    ]);
  });

  it("counts in the week the calls of the last days of the previous month", () => {
    const early = new Date("2026-12-03T12:00:00Z");
    const calls = [call("claude", "2026-11-30T10:00:00Z", 1), call("claude", "2026-12-02T10:00:00Z", 0.5)];
    expect(quotaReport({ readings: [], calls, now: early })).toEqual([
      { agent: "claude", spend: { week: { calls: 2, costUsd: 1.5 }, month: { calls: 1, costUsd: 0.5 } } },
    ]);
  });

  it("lists an agent with readings even if kj has not run it this month", () => {
    expect(quotaReport({ readings: [codexWeek], calls: [], now: NOW }).map((a) => a.agent)).toEqual(["codex"]);
  });
});

describe("GET /api/quota", () => {
  let home;
  let codex;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-quota-route-"));
    codex = fs.mkdtempSync(path.join(os.tmpdir(), "kj-quota-codex-"));
    vi.stubEnv("KARAJAN_HOME", home);
    vi.stubEnv("CODEX_HOME", codex);
    fs.mkdirSync(path.join(codex, "sessions", "2026", "11", "28"), { recursive: true });
    const line = { payload: { rate_limits: { primary: { used_percent: 12, window_minutes: 10080, resets_at: 1_800_000_000 } } } };
    fs.writeFileSync(path.join(codex, "sessions", "2026", "11", "28", "rollout-a.jsonl"), `${JSON.stringify(line)}\n`);
    appendUsage({ provider: "claude", role: "coder", model: "m", exitCode: 0, rescue: false, project: "/w", account: "personal", costUsd: 0.5 }, { home, now: new Date() });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(codex, { recursive: true, force: true });
  });

  // KJC-TSK-1840 PR3: with claude's last report kept by kj, claude gets its percentages instead.
  it("answers claude's windows from the report kj kept, not its spend", async () => {
    fs.mkdirSync(path.join(home, "quota"), { recursive: true });
    const info = { unifiedWindows: { five_hour: { utilization: 0.16, resetsAt: 1 }, seven_day: { utilization: 0.49, resetsAt: 2 } } };
    fs.writeFileSync(path.join(home, "quota", "claude.json"), JSON.stringify({ at: "2026-11-29T01:00:00Z", info }));
    const app = express();
    app.use("/api/quota", quotaRoutes);
    const claude = (await request(app).get("/api/quota")).body.agents.find((a) => a.agent === "claude");
    expect(claude.readings.map((r) => [r.window, r.usedPercent])).toEqual([["5h", 16], ["week", 49]]);
    expect(claude.spend).toBeUndefined();
  });

  it("answers codex's reading from its sessions and claude's spend from kj's record", async () => {
    const app = express();
    app.use("/api/quota", quotaRoutes);
    const res = await request(app).get("/api/quota");
    expect(res.status).toBe(200);
    expect(res.body.agents.find((a) => a.agent === "codex").readings[0]).toMatchObject({ window: "week", usedPercent: 12 });
    expect(res.body.agents.find((a) => a.agent === "claude").spend.month).toMatchObject({ calls: 1, costUsd: 0.5 });
  });
});
