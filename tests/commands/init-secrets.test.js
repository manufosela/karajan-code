// HU-5557: kj init keeps bootstrapped Sonar tokens only in home credentials (0600), manual fallback
// points to KJ_SONAR_TOKEN (never a yml), kept-out notes match field advice, and yml tokens still read.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/sonar/manager.js", () => ({ sonarUp: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }), checkVmMaxMapCount: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn(async (cmd) => (cmd === "docker" ? { exitCode: 0, stdout: "Docker 27", stderr: "" } : { exitCode: 1, stdout: "", stderr: "" })) }));
vi.mock("../../src/utils/wizard.js", () => ({ isTTY: vi.fn(() => false), createWizard: vi.fn(() => ({ confirm: vi.fn().mockResolvedValue(false), close: vi.fn() })) }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn().mockResolvedValue(undefined) }));

import { initCommand } from "../../src/commands/init.js";
import { loadConfig } from "../../src/config/loader.js";
import { resolveSonarToken, resolveSonarTokenAsync } from "../../src/sonar/config-resolver.js";
import { isTTY } from "../../src/utils/wizard.js";

const YML_ADVICE = /~\/\.karajan\/kj\.config\.yml|kj\.config\.local\.yml|\b(?:move|put|write|store|save|set|lives in)\b[^\n]*\.ya?ml\b/i;
const BASE_FLAGS = { global: true, harden: false, ollama: false, rtk: false, squeezr: false, qmd: false, rulesync: false };
const jsonResp = (status, body) => Promise.resolve({ status, text: () => Promise.resolve(typeof body === "string" ? body : JSON.stringify(body)) });
const SONAR = "MARKER_SONAR_HU5557", ADMIN = "MARKER_ADMIN_HU5557", CLOUD = "MARKER_CLOUD_HU5557"; // constants: no literal reads as a hardcoded secret
const BOOT = "MARKER_BOOT_HU5557", LEGACY = "MARKER_LEGACY_HU5557";
const KEPT_CASES = [
  ["sonarqube.token", `sonarqube:\n  token: ${SONAR}\n`, SONAR, ["sonarqube.token", "KJ_SONAR_TOKEN", "sonar-credentials.json", "sonar.token"], ["KJ_SONAR_ADMIN_PASSWORD", "sonar.admin-password", "sonarqube.admin_password", "sonarcloud.token"]],
  ["sonarqube.admin_password", `sonarqube:\n  admin_password: ${ADMIN}\n`, ADMIN, ["sonarqube.admin_password", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.admin-password"], ["KJ_SONAR_TOKEN", "sonar.token", "sonarqube.token", "sonarcloud.token"]],
  ["sonarcloud.token", `sonarcloud:\n  token: ${CLOUD}\n`, CLOUD, ["sonarcloud.token"], ["KJ_SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.token", "sonar.admin-password", "sonarqube.token", "sonarqube.admin_password"]],
];

let tmp, home, projectDir, origCwd;
beforeEach(() => {
  origCwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-init-secrets-"));
  home = path.join(tmp, "home"); projectDir = path.join(tmp, "project");
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(projectDir, { recursive: true });
  process.chdir(projectDir);
  vi.stubEnv("KARAJAN_HOME", home);
  for (const k of ["KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(k, "");
  isTTY.mockReturnValue(false);
});
afterEach(() => { process.chdir(origCwd); vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(tmp, { recursive: true, force: true }); });

const runInit = async (flags) => {
  const lines = []; const rec = (msg) => lines.push(String(msg));
  await initCommand({ logger: { debug: rec, info: rec, warn: rec, error: rec }, flags: { ...BASE_FLAGS, ...flags } });
  return lines.join("\n");
};

describe("kj init — Sonar secrets & advice (HU-5557)", () => {
  it.each([
    ["/tmp/kj-init-secrets-abcput/home/kj.config.yml", false],
    ["/tmp/kj-init-secrets-abcset/home/kj.config.yml", false],
    ["/tmp/kj-init-secrets-abcsave/home/kj.config.yml", false],
    ["put the token in kj.config.yml", true],
    ["Save it in x.yaml", true],
    ["lives in kj.config.yml", true],
    ["~/.karajan/kj.config.yml", true],
  ])("detects yml advice in %s: %s", (message, expected) => {
    expect(YML_ADVICE.test(message)).toBe(expected);
  });

  it("keeps a bootstrapped Sonar token only in Karajan home credentials (0600), never in the written config", async () => {
    fs.writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nsonarqube:\n  host: http://localhost:9000\n");
    isTTY.mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(jsonResp(200, { valid: true })).mockReturnValueOnce(jsonResp(204, "")).mockReturnValueOnce(jsonResp(200, "")).mockReturnValueOnce(jsonResp(200, { token: BOOT })));
    const log = await runInit({});
    const rawYml = fs.readFileSync(path.join(home, "kj.config.yml"), "utf8");
    const credFiles = ["sonar-credentials.json", "sonar.token"].map((n) => path.join(home, n)).filter((p) => fs.existsSync(p));
    expect([rawYml.includes(BOOT), yaml.load(rawYml)?.sonarqube?.token, await resolveSonarTokenAsync({}), log.includes(BOOT), YML_ADVICE.test(log)]).toEqual([false, undefined, BOOT, false, false]);
    expect(credFiles.length).toBeGreaterThan(0);
    if (process.platform !== "win32") expect(credFiles.map((f) => fs.statSync(f).mode & 0o777)).toEqual(credFiles.map(() => 0o600));
  });

  it("manual fallback tells the user to export KJ_SONAR_TOKEN and never to write the token in a yml", async () => {
    const logNonInteractive = await runInit({ noInteractive: true });
    expect([/export\s+KJ_SONAR_TOKEN/.test(logNonInteractive), YML_ADVICE.test(logNonInteractive)]).toEqual([true, false]);
    isTTY.mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(jsonResp(401, { errors: [{ msg: "no" }] })));
    const logAfter401 = await runInit({});
    expect([/export\s+KJ_SONAR_TOKEN/.test(logAfter401), YML_ADVICE.test(logAfter401)]).toEqual([true, false]);
  });

  it.each(KEPT_CASES)("kept-out note for %s follows the same field-specific advice without leaking the value", async (_f, yml, marker, mustInclude, mustExclude) => {
    fs.writeFileSync(path.join(home, "kj.config.yml"), yml);
    const log = await runInit({ noInteractive: true, sonar: false });
    expect([log.includes(marker), YML_ADVICE.test(log), mustInclude.filter((s) => !log.includes(s)), mustExclude.filter((s) => log.includes(s))]).toEqual([false, false, [], []]);
  });

  it("keeps reading a token already present in kj.config.yml until migration (HU-5558)", async () => {
    fs.writeFileSync(path.join(home, "kj.config.yml"), `sonarqube:\n  token: ${LEGACY}\n`);
    const { config } = await loadConfig(projectDir);
    expect([config.sonarqube.token, resolveSonarToken(config), await resolveSonarTokenAsync(config)]).toEqual([LEGACY, LEGACY, LEGACY]);
  });
});
