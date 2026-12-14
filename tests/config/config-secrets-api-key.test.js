// HU-5673: any api_key / apiKey field at any depth in a project's kj.config.yml is refused by
// the secrets check like the Sonar tokens, with advice to use `kj account rescue <provider>
// --key-stdin` or `--key-env <NAME>`.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSecretsCommand, configSecrets } from "../../src/config/secrets.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const YML_MOVE = /kj\.config\.local\.yml|~\/\.karajan\/kj\.config\.yml|(?:move|put|write|store|save|set)\b[^\n]*\.ya?ml\b/i;
const RESCUE_CMD_RE = /kj\s+account\s+rescue\s+(?:<provider>|\w+)/;
const MARKER_TOP = "MARKER_API_TOP_HU5673", MARKER_CAMEL = "MARKER_API_CAMEL_HU5673";
const MARKER_NESTED = "MARKER_API_NESTED_HU5673", MARKER_DEEP = "MARKER_API_DEEP_HU5673";
const MARKER_LIST = "MARKER_API_LIST_HU5673", MARKER_SONAR = "MARKER_SONAR_HU5673";

describe("configSecrets — api_key and apiKey at any depth (HU-5673)", () => {
  it("finds api_key and apiKey at top level, nested objects, deep paths and YAML variants", () => {
    expect(configSecrets(`api_key: ${MARKER_TOP}\n`)).toEqual(["api_key"]);
    expect(configSecrets(`apiKey: ${MARKER_CAMEL}\n`)).toEqual(["apiKey"]);
    expect(configSecrets(`claude:\n  api_key: ${MARKER_NESTED}\n`)).toEqual(["claude.api_key"]);
    expect(configSecrets(`roles:\n  coder:\n    options:\n      apiKey: ${MARKER_DEEP}\n`)).toEqual(["roles.coder.options.apiKey"]);
    expect(configSecrets(`coder_options: { api_key: ${MARKER_NESTED} }\n`)).toEqual(["coder_options.api_key"]);
    expect(configSecrets(`coder_options:\n  "api\\u005fkey": ${MARKER_NESTED}\n`)).toEqual(["coder_options.api_key"]);
    expect(configSecrets(`base: &b\n  apiKey: ${MARKER_DEEP}\nroles:\n  coder:\n    <<: *b\n`)).toContain("roles.coder.apiKey");
  });

  it("finds api_key inside arrays", () => {
    const found = configSecrets(`providers:\n  - name: claude\n    api_key: ${MARKER_LIST}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^providers(?:\.0|\[0\])\.api_key$/);
  });

  it("lets empty, null and absent api_key / apiKey fields through", () => {
    expect(configSecrets('api_key:\napiKey: null\nroles:\n  coder:\n    api_key: ""\n    apiKey: null\n')).toEqual([]);
  });
});

describe("checkSecretsCommand — api_key and apiKey refusal and rescue advice (HU-5673)", () => {
  let tmp;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-check-apikey-")); process.exitCode = undefined; });
  afterEach(() => { process.exitCode = undefined; fs.rmSync(tmp, { recursive: true, force: true }); });

  function runCheck(text) {
    const file = path.join(tmp, "kj.config.yml");
    fs.writeFileSync(file, text);
    const logger = { error: vi.fn() };
    checkSecretsCommand(file, { logger });
    return { exitCode: process.exitCode, out: logger.error.mock.calls.flat().join("\n") };
  }

  it.each([
    ["api_key", `api_key: ${MARKER_TOP}\n`, MARKER_TOP],
    ["claude.api_key", `claude:\n  api_key: ${MARKER_NESTED}\n`, MARKER_NESTED],
    ["roles.coder.apiKey", `roles:\n  coder:\n    apiKey: ${MARKER_DEEP}\n`, MARKER_DEEP],
  ])("refuses %s with rescue advice, never leaks the value or suggests another yml", (fieldPath, text, marker) => {
    const { exitCode, out } = runCheck(text);
    expect(exitCode).toBe(1);
    expect(out).toContain(fieldPath);
    expect(out).toMatch(/\bremove\b/i);
    expect(out).toMatch(RESCUE_CMD_RE);
    expect(out).toContain("--key-stdin");
    expect(out).toContain("--key-env");
    expect(out).not.toContain(marker);
    expect(YML_MOVE.test(out)).toBe(false);
    expect(out).not.toContain("KJ_SONAR_TOKEN");
  });

  it("reports api_key alongside Sonar tokens with each secret's own advice and no leaked values", () => {
    const { exitCode, out } = runCheck(`sonarqube:\n  token: ${MARKER_SONAR}\nroles:\n  coder:\n    api_key: ${MARKER_DEEP}\n`);
    expect(exitCode).toBe(1);
    expect(["sonarqube.token", "KJ_SONAR_TOKEN", "roles.coder.api_key", "--key-stdin", "--key-env"].filter((s) => !out.includes(s))).toEqual([]);
    expect(out).toMatch(RESCUE_CMD_RE);
    expect([MARKER_SONAR, MARKER_DEEP].some((m) => out.includes(m))).toBe(false);
  });

  it("refuses apiKey on stdin through `kj config --check-secrets -` (pre-commit path)", () => {
    const res = spawnSync(process.execPath, [path.join(REPO_ROOT, "bin", "kj.js"), "config", "--check-secrets", "-"], {
      input: `roles:\n  coder:\n    apiKey: ${MARKER_DEEP}\n`, encoding: "utf8", env: { ...process.env, KARAJAN_HOME: path.join(tmp, "kj-home") },
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("roles.coder.apiKey");
    expect(res.stderr).toMatch(RESCUE_CMD_RE);
    expect(res.stderr).toContain("--key-stdin");
    expect(res.stderr).toContain("--key-env");
    expect(res.stderr).not.toContain(MARKER_DEEP);
  });
});
