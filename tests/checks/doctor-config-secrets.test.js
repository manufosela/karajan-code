// HU-5559 (ADR 0077): kj doctor fails when any kj yml holds a secret or when git tracks or
// .gitignore re-includes .karajan/kj.config.yml, and reports both checks OK otherwise.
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

import { doctorCommand } from "../../src/commands/doctor.js";

const CLEAN_GI = ".karajan/*\n!.karajan/review-gate\n# !.karajan/kj.config.yml\n";
const REINC_GI = ".karajan/*\n!.karajan/review-gate\n!.karajan/kj.config.yml\n";
const YML_MOVE = /(?:move|put|write|store|save|set|keep)\b[^\n]*\.ya?ml\b/i;
const GI_FIX_CMD = /\b(kj\s+(?:harden|init|review|migrate|doctor)\b|(?:sed|grep|perl|node)\b[^\n]*\.gitignore)/i;
const UNTRACK_CMD = /git\s+rm\b[^\n]*--cached[^\n]*\.karajan\/kj\.config\.yml/;

let origCwd, tmp, home, projectDir;
const git = (...args) => execFileSync("git", ["-C", projectDir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { stdio: "ignore" });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, "utf8"); };
const textOf = (c) => `${c.detail}\n${c.fix ?? ""}`;
const namesGlobal = (text, file) => text.includes(file) || /global[^\n]*kj\.config\.yml|~\/\.karajan\/kj\.config\.yml/i.test(text);
const runDoctor = async () => {
  const lines = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => lines.push(a.join(" ")));
  try {
    const exitCode = await doctorCommand({ config: { projectDir }, checkOnly: true, json: true });
    return { exitCode, raw: lines.join("\n"), report: JSON.parse(lines.find((l) => l.trim().startsWith("{")) ?? "{}") };
  } finally { spy.mockRestore(); }
};

beforeEach(() => {
  origCwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-doctor-hu5559-"));
  home = path.join(tmp, "karajan-home");
  projectDir = path.join(tmp, "repo");
  for (const sub of ["sessions", "skills-cache", "logs"]) fs.mkdirSync(path.join(home, sub), { recursive: true });
  write(path.join(home, "kj.config.yml"), 'coder: claude\nsonarqube:\n  host: http://localhost:9000\n  token: ""\n');
  write(path.join(projectDir, ".gitignore"), CLEAN_GI);
  write(path.join(projectDir, ".karajan", "kj.config.yml"), "sonarqube:\n  host: http://localhost:9000\n  admin_password: null\n");
  write(path.join(projectDir, ".karajan", "kj.config.local.yml"), 'sonarcloud:\n  token: ""\n');
  git("init", "-q", "-b", "main"); git("add", ".gitignore"); git("commit", "-q", "-m", "init");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", ""); process.chdir(projectDir);
});

afterEach(() => { process.chdir(origCwd); vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(tmp, { recursive: true, force: true }); });

const SONAR = "MARKER_SONAR_HU5559", ADMIN = "MARKER_ADMIN_HU5559", CLOUD = "MARKER_CLOUD_HU5559"; // constants: no literal reads as a hardcoded secret
describe("kj doctor — kj yml secrets and .karajan/kj.config.yml git hygiene (HU-5559)", () => {
  it.each([
    ["global kj.config.yml", "sonarqube.token", () => path.join(home, "kj.config.yml"), null, `coder: claude\nsonarqube:\n  token: ${SONAR}\n`, SONAR, /KJ_SONAR_TOKEN|sonar-credentials\.json|sonar\.token/i],
    [".karajan/kj.config.yml", "sonarqube.admin_password", () => path.join(projectDir, ".karajan", "kj.config.yml"), ".karajan/kj.config.yml", `sonarqube:\n  admin_password: ${ADMIN}\n`, ADMIN, /KJ_SONAR_ADMIN_PASSWORD|sonar-credentials\.json|sonar\.admin-password/i],
    [".karajan/kj.config.local.yml", "sonarcloud.token", () => path.join(projectDir, ".karajan", "kj.config.local.yml"), ".karajan/kj.config.local.yml", `sonarcloud:\n  token: ${CLOUD}\n`, CLOUD, /remove|delete|strip/i],
  ])("fails when %s holds %s, naming file, key and fix without leaking the value", async (_lbl, key, getPath, rel, yml, marker, fixRe) => {
    const filePath = getPath();
    write(filePath, yml);
    const { exitCode, raw, report } = await runDoctor();
    const check = report.checks.find((c) => c.status === "FAIL" && textOf(c).includes(key));
    expect([exitCode, Boolean(check)]).toEqual([1, true]);
    const text = textOf(check);
    expect([text.includes(key), rel ? text.includes(rel) : namesGlobal(text, filePath), raw.includes(marker)]).toEqual([true, true, false]);
    expect([/remove|delete|strip|unset/i.test(check.fix ?? ""), fixRe.test(check.fix ?? ""), YML_MOVE.test(check.fix ?? "")]).toEqual([true, true, false]);
  });

  it("reports every secret across all three kj yml files at once (including flow/escaped YAML) without leaking values", async () => {
    const globalFile = path.join(home, "kj.config.yml");
    write(globalFile, `sonarcloud: { token: ${CLOUD} }\n`);
    write(path.join(projectDir, ".karajan", "kj.config.yml"), `sonarqube:\n  "to\\u006ben": ${SONAR}\n`);
    write(path.join(projectDir, ".karajan", "kj.config.local.yml"), `sonarqube:\n  admin_password: ${ADMIN}\n`);
    const { exitCode, raw, report } = await runDoctor();
    const failed = report.checks.filter((c) => c.status === "FAIL").map(textOf).join("\n");
    expect(exitCode).toBe(1);
    expect(["sonarqube.token", "sonarqube.admin_password", "sonarcloud.token", ".karajan/kj.config.yml", ".karajan/kj.config.local.yml"].filter((s) => !failed.includes(s))).toEqual([]);
    expect([namesGlobal(failed, globalFile), [SONAR, ADMIN, CLOUD].some((m) => raw.includes(m))]).toEqual([true, false]);
  });

  it("fails when .gitignore re-includes .karajan/kj.config.yml, with the command that fixes it", async () => {
    write(path.join(projectDir, ".gitignore"), REINC_GI);
    const { exitCode, report } = await runDoctor();
    const check = report.checks.find((c) => c.status === "FAIL" && textOf(c).includes(".karajan/kj.config.yml"));
    expect([exitCode, Boolean(check)]).toEqual([1, true]);
    expect([/\.gitignore|re-?includ/i.test(textOf(check)), GI_FIX_CMD.test(check.fix ?? ""), UNTRACK_CMD.test(check.fix ?? "")]).toEqual([true, true, false]);
  });

  it("fails when git tracks .karajan/kj.config.yml, with the git rm --cached command", async () => {
    git("add", "-f", ".karajan/kj.config.yml"); git("commit", "-q", "-m", "track config");
    const { exitCode, report } = await runDoctor();
    const check = report.checks.find((c) => c.status === "FAIL" && textOf(c).includes(".karajan/kj.config.yml"));
    expect([exitCode, Boolean(check)]).toEqual([1, true]);
    expect([/track/i.test(textOf(check)), UNTRACK_CMD.test(check.fix ?? "")]).toEqual([true, true]);
  });

  it("reports both fixing commands when .gitignore re-includes .karajan/kj.config.yml and git also tracks it", async () => {
    write(path.join(projectDir, ".gitignore"), REINC_GI);
    git("add", "-f", ".karajan/kj.config.yml"); git("commit", "-q", "-m", "re-include and track");
    const { exitCode, report } = await runDoctor();
    const check = report.checks.find((c) => c.status === "FAIL" && textOf(c).includes(".karajan/kj.config.yml"));
    expect([exitCode, Boolean(check)]).toEqual([1, true]);
    expect([GI_FIX_CMD.test(check.fix ?? ""), UNTRACK_CMD.test(check.fix ?? "")]).toEqual([true, true]);
  });

  it("reports both checks as OK when no kj yml holds a secret and .karajan/kj.config.yml is neither re-included nor tracked", async () => {
    const clean = await runDoctor();
    write(path.join(home, "kj.config.yml"), `sonarqube:\n  token: ${SONAR}\n`);
    const withSecret = await runDoctor();
    write(path.join(home, "kj.config.yml"), "coder: claude\n");
    write(path.join(projectDir, ".gitignore"), REINC_GI);
    const withReInc = await runDoctor();
    write(path.join(projectDir, ".gitignore"), CLEAN_GI);
    fs.rmSync(path.join(projectDir, ".karajan"), { recursive: true, force: true });
    const cleanAbsent = await runDoctor();

    const secretCheck = withSecret.report.checks.find((c) => c.status === "FAIL" && textOf(c).includes("sonarqube.token"));
    const gitCheck = withReInc.report.checks.find((c) => c.status === "FAIL" && textOf(c).includes(".karajan/kj.config.yml"));
    expect([clean.exitCode, cleanAbsent.exitCode, Boolean(secretCheck), Boolean(gitCheck)]).toEqual([0, 0, true, true]);
    expect(secretCheck.name).not.toBe(gitCheck.name);
    expect([clean.report.checks.find((c) => c.name === secretCheck.name)?.status, clean.report.checks.find((c) => c.name === gitCheck.name)?.status]).toEqual(["OK", "OK"]);
    expect([cleanAbsent.report.checks.find((c) => c.name === secretCheck.name)?.status, cleanAbsent.report.checks.find((c) => c.name === gitCheck.name)?.status]).toEqual(["OK", "OK"]);
  });
});
