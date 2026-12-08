// KJC-TSK-1234 (ADR 0032): the project's kj.config.yml travels with the repo, so it is judged by
// its parsed YAML: a value in sonarqube.token, sonarqube.admin_password or sonarcloud.token is a
// secret, however the YAML spells it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSecretsCommand, configSecrets } from "../../src/config/secrets.js";

describe("configSecrets", () => {
  it("finds every schema secret with a value, in any YAML form", () => {
    for (const text of [
      "sonarqube:\n  token: sqp_abc\n",
      "sonarqube: { host: h, token: sqp_flow }\n",
      "sonarqube:\n  \"token\": sqp_quoted\n",
      "sonarqube:\n  \"to\\u006ben\": sqp_escaped\n",
      "sonarqube:\n  token: \" secret\"\n",
      "sonarqube:\n  token: |\n    sqp_multiline\n",
      "base: &b\n  token: sqp_anchor\nsonarqube:\n  <<: *b\n",
    ]) {
      expect(configSecrets(text), text).toEqual(["sonarqube.token"]);
    }
    expect(configSecrets("sonarqube: {'admin_password': 'pw'}\nsonarcloud:\n  token: sc\n")).toEqual(["sonarqube.admin_password", "sonarcloud.token"]);
  });

  it("lets empty secrets and keys that only contain the word through", () => {
    expect(configSecrets("sonarqube:\n  token:\n  admin_password: null\nsonarcloud:\n  token: \"\"\nguards:\n  non_secret_assignments: [a]\n  token: x\n")).toEqual([]);
    expect(configSecrets("")).toEqual([]);
  });

  it("fails on a duplicated key, which could hide a secret behind an empty value", () => {
    expect(() => configSecrets("sonarqube:\n  token: sqp_abc\n  token: \"\"\n")).toThrow(/duplicated mapping key/);
  });
});

// HU-5557: field-specific removal advice, never suggesting another yml and never printing values.
const YML_MOVE = /kj\.config\.local\.yml|~\/\.karajan\/kj\.config\.yml|(?:move|put|write|store|save|set)\b[^\n]*\.ya?ml\b/i;
const SONAR = "MARKER_SONAR_HU5557", ADMIN = "MARKER_ADMIN_HU5557", CLOUD = "MARKER_CLOUD_HU5557"; // constants: no literal reads as a hardcoded secret
const FIELD_CASES = [
  ["sonarqube.token", `sonarqube:\n  token: ${SONAR}\n`, SONAR, ["sonarqube.token", "KJ_SONAR_TOKEN", "sonar-credentials.json", "sonar.token"], ["KJ_SONAR_ADMIN_PASSWORD", "sonar.admin-password", "sonarqube.admin_password", "sonarcloud.token"]],
  ["sonarqube.admin_password", `sonarqube:\n  admin_password: ${ADMIN}\n`, ADMIN, ["sonarqube.admin_password", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.admin-password"], ["KJ_SONAR_TOKEN", "sonar.token", "sonarqube.token", "sonarcloud.token"]],
  ["sonarcloud.token", `sonarcloud:\n  token: ${CLOUD}\n`, CLOUD, ["sonarcloud.token"], ["KJ_SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.token", "sonar.admin-password", "sonarqube.token", "sonarqube.admin_password"]],
];

describe("checkSecretsCommand (HU-5557)", () => {
  let tmp;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-check-secrets-")); process.exitCode = undefined; });
  afterEach(() => { process.exitCode = undefined; fs.rmSync(tmp, { recursive: true, force: true }); });
  const runCheck = (text) => {
    const file = path.join(tmp, "kj.config.yml");
    fs.writeFileSync(file, text);
    const logger = { error: vi.fn() };
    checkSecretsCommand(file, { logger });
    return { exitCode: process.exitCode, out: logger.error.mock.calls.flat().join("\n") };
  };

  it.each(FIELD_CASES)("refuses %s with field-only removal advice, no yml suggestion and no leaked value", (_f, text, marker, mustInclude, mustExclude) => {
    const { exitCode, out } = runCheck(text);
    expect([exitCode, /\bremove\b/i.test(out), out.includes(marker), YML_MOVE.test(out)]).toEqual([1, true, false, false]);
    expect(mustInclude.filter((s) => !out.includes(s))).toEqual([]);
    expect(mustExclude.filter((s) => out.includes(s))).toEqual([]);
  });

  it("reports every secret present together without leaking any value", () => {
    const { exitCode, out } = runCheck(`sonarqube:\n  token: ${SONAR}\n  admin_password: ${ADMIN}\nsonarcloud:\n  token: ${CLOUD}\n`);
    expect([exitCode, /\bremove\b/i.test(out), YML_MOVE.test(out)]).toEqual([1, true, false]);
    expect(["sonarqube.token", "KJ_SONAR_TOKEN", "sonar.token", "sonarqube.admin_password", "KJ_SONAR_ADMIN_PASSWORD", "sonar.admin-password", "sonar-credentials.json", "sonarcloud.token"].filter((s) => !out.includes(s))).toEqual([]);
    expect([SONAR, ADMIN, CLOUD].filter((m) => out.includes(m))).toEqual([]);
  });
});
