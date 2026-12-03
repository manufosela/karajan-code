import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setRescue } from "../../src/accounts/rescue.js";
import { rescuePlan } from "../../src/accounts/rescue-plan.js";
import { appendUsage } from "../../src/usage/record.js";

// HU-4623 (ADR 0064 decision 4): with the project's accounts out, may the rescue key serve this call?
let home;
const lent = "rescue-test-value";
const noon = new Date("2026-12-02T12:00:00Z");
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-home-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const plan = (extra = {}) => rescuePlan("claude", { home, now: noon, role: "coder", model: "sonnet", ...extra });
const spend = (costUsd, when = noon) =>
  appendUsage({ provider: "claude", rescue: true, costUsd }, { home, now: when });

describe("rescuePlan", () => {
  it("hands back the provider's key variable when the rules allow the call", () => {
    setRescue("claude", { key: lent, rules: { dailyBudget: 5 } }, { home });
    expect(plan()).toEqual({ env: { ANTHROPIC_API_KEY: lent } });
  });

  it("names the reason and carries no key when there is none stored", () => {
    expect(plan()).toEqual({ denied: "no-key" });
  });

  it("denies a role the rules leave out", () => {
    setRescue("claude", { key: lent, rules: { roles: ["reviewer"] } }, { home });
    expect(plan()).toEqual({ denied: "role" });
  });

  it("counts only the rescue cost of today and of this month", () => {
    setRescue("claude", { key: lent, rules: { dailyBudget: 5, monthlyBudget: 8 } }, { home });
    spend(3);
    spend(99, new Date("2026-11-30T12:00:00Z"));
    appendUsage({ provider: "claude", rescue: false, costUsd: 99 }, { home, now: noon });
    expect(plan()).toEqual({ env: { ANTHROPIC_API_KEY: lent } });
    spend(2);
    expect(plan()).toEqual({ denied: "daily-budget" });
    spend(4, new Date("2026-12-01T12:00:00Z"));
    expect(plan({ now: new Date("2026-12-03T12:00:00Z") })).toEqual({ denied: "monthly-budget" });
  });

  it("never lends a key to a provider with no key variable", () => {
    setRescue("codex", { key: lent }, { home });
    expect(rescuePlan("codex", { home, now: noon })).toEqual({ env: { OPENAI_API_KEY: lent } });
    expect(() => rescuePlan("gemini", { home, now: noon })).toThrow(/gemini/);
  });
});
