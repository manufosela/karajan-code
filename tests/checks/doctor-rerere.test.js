// HU-5580: kj doctor warns (never fails) with the exact command to turn
// rerere.enabled on whenever a repo does not have it set to true.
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
vi.mock("../../src/checks/action-pins.js", () => ({
  createActionPinsCheck: () => ({ name: "action-pins", label: "action-pins", strategy: "none", detect: async () => ({ ok: true, hidden: true, detail: "" }) }),
}));
vi.mock("../../src/checks/event-policy.js", () => ({
  createEventPolicyCheck: () => ({ name: "event-policy", label: "event-policy", strategy: "none", detect: async () => ({ ok: true, hidden: true, detail: "" }) }),
}));

import { doctorCommand } from "../../src/commands/doctor.js";
import { hardenCommand } from "../../src/commands/harden.js";

const CLEAN_GI = ".karajan/*\n!.karajan/review-gate\n# !.karajan/kj.config.yml\n";
const ENABLE_RERERE_CMD = /\b(?:git(?:\s+-C\s+(?:'[^']*'|"[^"]*"|\S+))?\s+config(?:\s+--(?:local|bool))*\s+rerere\.enabled\s+true|kj\s+harden)\b/;

let origCwd;
let tmp;
let home;
let projectDir;
let globalConfig;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const git = (...args) =>
  execFileSync("git", ["-C", projectDir, "-c", "user.email=marker@example.test", "-c", "user.name=MARKER_USER_HU5580", ...args], { stdio: "ignore" });
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
};
const mentionsRerere = (c) => /\brerere\b/i.test(`${c.name} ${c.label} ${c.detail} ${c.fix ?? ""}`);

const runDoctor = async ({ checkOnly = false } = {}) => {
  const lines = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => lines.push(a.join(" ")));
  try {
    const exitCode = await doctorCommand({ config: { projectDir }, checkOnly, json: true });
    return { exitCode, report: JSON.parse(lines.find((l) => l.trim().startsWith("{")) ?? "{}") };
  } finally {
    spy.mockRestore();
  }
};

beforeEach(() => {
  origCwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-doctor-hu5580-"));
  home = path.join(tmp, "karajan-home");
  projectDir = path.join(tmp, "repo");
  globalConfig = path.join(tmp, "gitconfig");
  for (const sub of ["sessions", "skills-cache", "logs"]) fs.mkdirSync(path.join(home, sub), { recursive: true });
  write(path.join(home, "kj.config.yml"), "coder: claude\n");
  write(globalConfig, "");
  write(path.join(projectDir, ".gitignore"), CLEAN_GI);
  vi.stubEnv("KARAJAN_HOME", home);
  vi.stubEnv("KJ_HOME", "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git("init", "-q", "-b", "main");
  git("add", ".gitignore");
  git("commit", "-q", "-m", "chore: init");
  process.chdir(projectDir);
});

afterEach(() => {
  process.chdir(origCwd);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("kj doctor — git rerere check (HU-5580)", () => {
  it("warns (never fails) and gives the exact repo-local command when rerere.enabled is unset", async () => {
    const { exitCode, report } = await runDoctor();
    const check = report.checks.find(mentionsRerere);
    expect(exitCode).toBe(0);
    expect(check).toBeDefined();
    expect(check.status).toBe("WARN");
    expect(check.fix ?? "").toMatch(ENABLE_RERERE_CMD);
    expect(check.fix ?? "").not.toMatch(/--global/);
    expect(check.fix ?? "").not.toMatch(/rerere\.autoupdate\s+true/i);
  });

  it("warns (never fails) and gives the exact repo-local command when rerere.enabled is false", async () => {
    git("config", "--local", "rerere.enabled", "false");
    const { exitCode, report } = await runDoctor();
    const check = report.checks.find(mentionsRerere);
    expect(exitCode).toBe(0);
    expect(check).toBeDefined();
    expect(check.status).toBe("WARN");
    expect(check.fix ?? "").toMatch(ENABLE_RERERE_CMD);
    expect(check.fix ?? "").not.toMatch(/--global/);
  });

  it("reports OK without warning once rerere.enabled is set to true in the repo config", async () => {
    const before = await runDoctor({ checkOnly: true });
    const offCheck = before.report.checks.find(mentionsRerere);
    expect(offCheck?.status).toBe("WARN");

    git("config", "--local", "rerere.enabled", "true");
    const after = await runDoctor({ checkOnly: true });
    const onCheck = after.report.checks.find((c) => c.name === offCheck.name);
    expect(after.exitCode).toBe(0);
    expect(onCheck?.status).toBe("OK");
    expect(after.report.checks.filter((c) => c.status !== "OK" && mentionsRerere(c))).toEqual([]);
  });

  it("clears the rerere warning after kj harden runs on the repo", async () => {
    const before = await runDoctor({ checkOnly: true });
    expect(before.report.checks.find(mentionsRerere)?.status).toBe("WARN");

    const hardened = await hardenCommand({ projectDir, ci: false, guidelines: false, config: false, logger });
    expect(hardened.ok).toBe(true);

    const after = await runDoctor({ checkOnly: true });
    expect(after.exitCode).toBe(0);
    expect(after.report.checks.filter((c) => c.status !== "OK" && mentionsRerere(c))).toEqual([]);
  });
});
