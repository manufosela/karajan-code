// HU-5673: kj doctor shows, per provider with a rescue key, whether it is on, its rules
// (limit, window, roles, models), its daily and monthly budget, and what was spent today
// and this month — never the key.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/checks/binaries.js", () => ({ getBinaryChecks: () => [] }));
vi.mock("../../src/checks/sonar.js", () => ({ getSonarChecks: () => [] }));
vi.mock("../../src/checks/ollama.js", () => ({ getOllamaChecks: () => [] }));
vi.mock("../../src/checks/embedder-load.js", () => ({ getEmbedderLoadChecks: () => [] }));
vi.mock("../../src/checks/ports.js", () => ({ getPortChecks: () => [] }));
vi.mock("../../src/checks/mcp-health.js", () => ({ getMcpHealthChecks: () => [] }));
vi.mock("../../src/checks/skills.js", () => ({ getSkillsChecks: () => [] }));
vi.mock("../../src/checks/hardware.js", () => ({ getHardwareChecks: () => [] }));
vi.mock("../../src/checks/squeezr.js", () => ({ getSqueezrChecks: () => [] }));
vi.mock("../../src/checks/rtk.js", () => ({ getRtkChecks: () => [] }));
vi.mock("../../src/checks/qmd.js", () => ({ getQmdChecks: () => [] }));
vi.mock("../../src/checks/agent-rules.js", () => ({ getAgentRulesChecks: () => [] }));
vi.mock("../../src/checks/method.js", () => ({ getMethodChecks: () => [] }));
vi.mock("../../src/checks/ci.js", () => ({ getCiChecks: () => [] }));
vi.mock("../../src/checks/dangling-hooks.js", () => ({ getDanglingHookChecks: () => [] }));
vi.mock("../../src/checks/hook-guards.js", () => ({ getHookGuardChecks: () => [] }));
vi.mock("../../src/harden/phone-invite.js", () => ({ getPhoneChecks: () => [] }));
vi.mock("../../src/checks/action-pins.js", () => ({ createActionPinsCheck: () => ({ name: "action-pins", label: "action-pins", strategy: "none", detect: async () => ({ ok: true, hidden: true, detail: "" }) }) }));
vi.mock("../../src/checks/event-policy.js", () => ({ createEventPolicyCheck: () => ({ name: "event-policy", label: "event-policy", strategy: "none", detect: async () => ({ ok: true, hidden: true, detail: "" }) }) }));

import { removeRescue, setRescue } from "../../src/accounts/rescue.js";
import { doctorCommand } from "../../src/commands/doctor.js";
import { appendUsage } from "../../src/usage/record.js";

const CLEAN_GI = ".karajan/*\n!.karajan/review-gate\n# !.karajan/kj.config.yml\n";
const CLAUDE_MARKER = "MARKER_CLAUDE_RESCUE_HU5673";
const CODEX_MARKER = "MARKER_CODEX_RESCUE_HU5673";
const NOW = new Date("2026-06-15T12:00:00Z");
const CHECK_LINE = /^(?:OK|FIXED|WARN|FAIL|SKIP|TIME)\s+/;
const RESCUE_LINE = /\b(?:rescue|api\s+key\s+fallback)\b/i;

let origCwd, tmp, home, projectDir;
const git = (...args) => execFileSync("git", ["-C", projectDir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "ignore" });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, "utf8"); };

function rescueBlock(out) {
  const lines = out.split("\n");
  const picked = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!RESCUE_LINE.test(lines[i])) continue;
    picked.push(lines[i]);
    while (i + 1 < lines.length && lines[i + 1].trim() !== "" && !CHECK_LINE.test(lines[i + 1])) picked.push(lines[++i]);
  }
  return picked.join("\n");
}

async function runDoctor({ json = false, verbose = false } = {}) {
  const lines = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => lines.push(a.join(" ")));
  try {
    const exitCode = await doctorCommand({ config: { projectDir }, checkOnly: true, json, verbose });
    return { exitCode, out: lines.join("\n"), report: json ? JSON.parse(lines.find((l) => l.trim().startsWith("{")) ?? "{}") : null };
  } finally { spy.mockRestore(); }
}

beforeEach(() => {
  origCwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-doctor-hu5673-"));
  home = path.join(tmp, "karajan-home");
  projectDir = path.join(tmp, "repo");
  for (const sub of ["sessions", "skills-cache", "logs"]) fs.mkdirSync(path.join(home, sub), { recursive: true });
  write(path.join(home, "kj.config.yml"), "coder: claude\n");
  write(path.join(projectDir, ".gitignore"), CLEAN_GI);
  git("init", "-q", "-b", "main"); git("add", ".gitignore"); git("commit", "-q", "-m", "chore: init");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", "");
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  process.chdir(projectDir);
});

afterEach(() => {
  vi.useRealTimers(); process.chdir(origCwd); vi.unstubAllEnvs(); vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("kj doctor — rescue key status, rules, budgets and spend (HU-5673)", () => {
  it("shows on status, rules, budgets and today/month rescue spend for a provider, never the key", async () => {
    setRescue("claude", {
      key: CLAUDE_MARKER,
      rules: { when: { limit: true, window: { from: 22, to: 6 } }, roles: ["tester", "refactorer"], models: ["claude-sonnet-4-6", "claude-opus-4-6"], dailyBudget: 17.25, monthlyBudget: 185.75 },
    }, { home });
    appendUsage({ provider: "claude", rescue: true, costUsd: 2.25 }, { home, now: new Date("2026-06-15T10:00:00Z") });
    appendUsage({ provider: "claude", rescue: true, costUsd: 7.5 }, { home, now: new Date("2026-06-03T10:00:00Z") });
    appendUsage({ provider: "claude", rescue: true, costUsd: 50 }, { home, now: new Date("2026-05-20T10:00:00Z") });
    appendUsage({ provider: "claude", rescue: false, costUsd: 40 }, { home, now: new Date("2026-06-15T11:00:00Z") });

    const human = await runDoctor();
    const verbose = await runDoctor({ verbose: true });
    const asJson = await runDoctor({ json: true });
    const block = rescueBlock(human.out);

    expect(human.exitCode).toBe(0);
    expect(block).toMatch(/claude/i);
    expect(block).toMatch(/\b(?:on|enabled|active|key\s+set|configured)\b/i);
    expect(block).toMatch(/\blimit\b/i);
    expect(block).toMatch(/\b22\b[^\n]*\b0?6\b/);
    expect(block).toMatch(/daily|today|day/i);
    expect(block).toMatch(/month/i);
    expect(["tester", "refactorer", "claude-sonnet-4-6", "claude-opus-4-6", "17.25", "185.75", "2.25", "9.75"].filter((s) => !block.includes(s))).toEqual([]);
    expect(["42.25", "49.75", "59.75"].filter((s) => block.includes(s))).toEqual([]);
    expect([human.out, verbose.out, asJson.out].some((s) => s.includes(CLAUDE_MARKER))).toBe(false);
  });

  it("shows each configured provider with its own rules, budgets and spend, never leaking either key", async () => {
    setRescue("claude", { key: CLAUDE_MARKER, rules: { when: { limit: true }, roles: ["tester"], models: ["claude-sonnet-4-6"], dailyBudget: 17.25, monthlyBudget: 185.75 } }, { home });
    setRescue("codex", { key: CODEX_MARKER, rules: { when: { window: { from: 1, to: 5 } }, roles: ["security"], models: ["gpt-5.4"], dailyBudget: 23.25, monthlyBudget: 240.75 } }, { home });
    appendUsage({ provider: "claude", rescue: true, costUsd: 2.25 }, { home, now: new Date("2026-06-15T09:00:00Z") });
    appendUsage({ provider: "codex", rescue: true, costUsd: 1.25 }, { home, now: new Date("2026-06-15T10:00:00Z") });
    appendUsage({ provider: "codex", rescue: true, costUsd: 3.5 }, { home, now: new Date("2026-06-02T10:00:00Z") });

    const human = await runDoctor();
    const asJson = await runDoctor({ json: true });
    const block = rescueBlock(human.out);

    expect(human.exitCode).toBe(0);
    expect(block).toMatch(/claude/i);
    expect(block).toMatch(/codex/i);
    expect(block).toMatch(/\b0?1\b[^\n]*\b0?5\b/);
    expect(["tester", "claude-sonnet-4-6", "17.25", "185.75", "2.25", "security", "gpt-5.4", "23.25", "240.75", "1.25", "4.75"].filter((s) => !block.includes(s))).toEqual([]);
    expect([human.out, asJson.out].some((s) => s.includes(CLAUDE_MARKER) || s.includes(CODEX_MARKER))).toBe(false);
  });

  it("handles an uncapped rescue key with zero spend cleanly and stops showing it once removed", async () => {
    setRescue("codex", { key: CODEX_MARKER, rules: {} }, { home });

    const withKey = await runDoctor();
    const blockWith = rescueBlock(withKey.out);
    expect(withKey.exitCode).toBe(0);
    expect(blockWith).toMatch(/codex/i);
    expect(blockWith).toMatch(/\b(?:on|enabled|active|key\s+set|configured)\b/i);
    expect(blockWith).toMatch(/\$?0(?:\.00)?\b/);
    expect(blockWith).not.toMatch(/\b(?:undefined|NaN)\b/);
    expect(withKey.out).not.toContain(CODEX_MARKER);

    removeRescue("codex", { home });
    const afterRemove = await runDoctor();
    expect(afterRemove.exitCode).toBe(0);
    expect(rescueBlock(afterRemove.out)).not.toMatch(/codex[^\n]*\b(?:on|enabled|active|key\s+set)\b/i);
    expect(afterRemove.out).not.toContain(CODEX_MARKER);
  });

  it("fails the secrets check when .karajan/kj.config.yml holds an api_key, advising kj account rescue", async () => {
    const apiMarker = "MARKER_DOCTOR_API_HU5673";
    write(path.join(projectDir, ".karajan", "kj.config.yml"), `roles:\n  coder:\n    api_key: ${apiMarker}\n`);

    const { exitCode, out, report } = await runDoctor({ json: true });
    const check = report.checks.find((c) => c.status === "FAIL" && `${c.detail}\n${c.fix ?? ""}`.includes("roles.coder.api_key"));

    expect(exitCode).toBe(1);
    expect(check).toBeDefined();
    expect(check.fix ?? "").toMatch(/kj\s+account\s+rescue\s+(?:<provider>|\w+)/);
    expect(check.fix ?? "").toContain("--key-stdin");
    expect(check.fix ?? "").toContain("--key-env");
    expect(out).not.toContain(apiMarker);
  });
});
