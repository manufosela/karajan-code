// HU-5673: kj account rescue <provider> setting a key with no --daily and no --monthly budget
// warns that the API spend is uncapped and names the flags to cap it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rescueKey } from "../../src/accounts/rescue.js";
import { accountCommand } from "../../src/commands/account.js";

const MARKER_VALUE = "MARKER_RESCUE_HU5673";
const UNCAPPED_RE = /uncapped|no\s+(?:spend\s+)?(?:cap|budget|limit)|without\s+(?:a\s+)?(?:spend\s+)?(?:cap|budget|limit)|unlimited/i;

let home;

function run(args, extra = {}) {
  const printed = [];
  const warned = [];
  const warnSpy = vi.spyOn(console, "warn").mockImplementation((...a) => warned.push(a.join(" ")));
  const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => warned.push(a.join(" ")));
  try {
    accountCommand("rescue", { provider: "claude", ...args }, {
      home, print: (line) => printed.push(line), readStdin: () => `${MARKER_VALUE}\n`, env: { RESCUE_ENV_VAR: MARKER_VALUE }, ...extra,
    });
    return { printed, warned, all: [...printed, ...warned].join("\n") };
  } finally { warnSpy.mockRestore(); errSpy.mockRestore(); }
}

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "kj-rescue-uncapped-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(home, { recursive: true, force: true }); });

describe("kj account rescue — uncapped spend warning (HU-5673)", () => {
  it("warns that API spend is uncapped and names --daily and --monthly when setting a key via --key-stdin without budgets", () => {
    const res = run({ keyStdin: true });
    expect(rescueKey("claude", { home })).toBe(MARKER_VALUE);
    expect(res.all).toMatch(UNCAPPED_RE);
    expect(res.all).toContain("--daily");
    expect(res.all).toContain("--monthly");
    expect(res.all).not.toContain(MARKER_VALUE);
  });

  it("warns when setting a key via --key-env with only non-budget rules", () => {
    const res = run({ provider: "codex", keyEnv: "RESCUE_ENV_VAR", limit: true, roles: "coder" });
    expect(rescueKey("codex", { home })).toBe(MARKER_VALUE);
    expect(res.all).toMatch(UNCAPPED_RE);
    expect(res.all).toContain("--daily");
    expect(res.all).toContain("--monthly");
    expect(res.all).not.toContain(MARKER_VALUE);
  });

  it.each([
    ["--daily only", { keyStdin: true, daily: "5" }],
    ["--monthly only", { keyStdin: true, monthly: "50" }],
    ["both --daily and --monthly", { keyEnv: "RESCUE_ENV_VAR", daily: "5", monthly: "50" }],
  ])("does not warn when %s caps the spend", (_label, flags) => {
    const res = run(flags);
    expect(rescueKey("claude", { home })).toBe(MARKER_VALUE);
    expect(res.all).not.toMatch(/uncapped|--daily|--monthly/i);
    expect(res.all).not.toContain(MARKER_VALUE);
  });

  it("does not warn when rotating a key whose stored rules already have a budget", () => {
    run({ keyStdin: true, daily: "10" });
    const res = run({ keyEnv: "RESCUE_ENV_VAR" });
    expect(rescueKey("claude", { home })).toBe(MARKER_VALUE);
    expect(res.all).not.toMatch(/uncapped|--daily|--monthly/i);
    expect(res.all).not.toContain(MARKER_VALUE);
  });
});
