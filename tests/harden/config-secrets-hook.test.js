// KJC-TSK-1234 (ADR 0032): the project's kj.config.yml travels with the repo, so the generated
// pre-commit hands its staged version to kj, which parses it and refuses a secret in it.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookBody, SHEBANG } from "../../src/harden/hook-templates.js";
import { datePath, SYSTEM_PATH } from "./_fake-kj.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const lines = hookBody("pre-commit", {}).split("\n");
const start = lines.findIndex((l) => l.includes("KJC-TSK-1234"));
const block = lines.slice(start, lines.indexOf("fi", start) + 1).join("\n");
const SONAR_RENAMED = "MARKER_SONAR_HU5296"; // constant: no literal reads as a hardcoded secret
let repo;
let shim;
const git = (...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo });
const stageConfig = (text) => {
  fs.mkdirSync(path.join(repo, ".karajan"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".karajan", "kj.config.yml"), text);
  git("add", "-f", ".karajan/kj.config.yml");
};
// PATH holds only the kj shim and the system tools, so "no kj" can be tested too.
const check = (withKj = true, pathEnv = `${withKj ? `${shim}:` : ""}${SYSTEM_PATH}`) => spawnSync("sh", ["-c", block], {
  cwd: repo, encoding: "utf8",
  env: { ...process.env, PATH: pathEnv, KARAJAN_HOME: path.join(repo, "kj-home"), TZ: "UTC" },
});
beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-config-secrets-"));
  shim = path.join(repo, "bin-shim");
  fs.mkdirSync(shim);
  fs.writeFileSync(path.join(shim, "kj"), `${SHEBANG}\nexec "${process.execPath}" "${path.join(REPO_ROOT, "bin", "kj.js")}" "$@"\n`, { mode: 0o755 });
  git("init", "-q", "-b", "main");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("pre-commit: no secret in the shared kj.config.yml", () => {
  it("is part of the generated pre-commit", () => {
    expect(start).toBeGreaterThan(-1);
  });

  // HU-5557: field-specific removal advice, never moving to another yml and never printing values.
  const SONAR = "MARKER_SONAR_HU5557", ADMIN = "MARKER_ADMIN_HU5557", CLOUD = "MARKER_CLOUD_HU5557"; // constants: no literal reads as a hardcoded secret
  it.each([
    ["sonarqube.token", `sonarqube:\n  "to\\u006ben": ${SONAR}\n`, SONAR, ["sonarqube.token", "KJ_SONAR_TOKEN", "sonar-credentials.json", "sonar.token"], ["KJ_SONAR_ADMIN_PASSWORD", "sonar.admin-password", "sonarqube.admin_password", "sonarcloud.token"]],
    ["sonarqube.admin_password", `sonarqube:\n  admin_password: ${ADMIN}\n`, ADMIN, ["sonarqube.admin_password", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.admin-password"], ["KJ_SONAR_TOKEN", "sonar.token", "sonarqube.token", "sonarcloud.token"]],
    ["sonarcloud.token", `sonarcloud:\n  token: ${CLOUD}\n`, CLOUD, ["sonarcloud.token"], ["KJ_SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD", "sonar-credentials.json", "sonar.token", "sonar.admin-password", "sonarqube.token", "sonarqube.admin_password"]],
  ])("refuses %s with field-specific removal advice, never another yml or the value", (_f, text, marker, mustInclude, mustExclude) => {
    stageConfig(text);
    const res = check();
    expect([res.status, /\bremove\b/i.test(res.stderr), res.stderr.includes(marker), /kj\.config\.local\.yml|~\/\.karajan\/kj\.config\.yml|(?:move|put|write|store|save|set)\b[^\n]*\.ya?ml\b/i.test(res.stderr)]).toEqual([1, true, false, false]);
    expect(mustInclude.filter((s) => !res.stderr.includes(s))).toEqual([]);
    expect(mustExclude.filter((s) => res.stderr.includes(s))).toEqual([]);
  });

  it("lets a config without secrets through, and does nothing when it is not staged", () => {
    stageConfig("sonarqube:\n  host: http://localhost:9000\n  token:\n");
    expect(check().status).toBe(0);
    git("rm", "-q", "--cached", ".karajan/kj.config.yml");
    expect(check().status).toBe(0);
  });

  // HU-5296: a rename into the shared config is a staged config like any other.
  it("checks a file renamed into the shared config", () => {
    fs.writeFileSync(path.join(repo, "draft.yml"), `sonarqube:\n  token: ${SONAR_RENAMED}\n`);
    git("add", "draft.yml");
    git("commit", "-q", "--no-verify", "-m", "draft");
    fs.mkdirSync(path.join(repo, ".karajan"));
    git("mv", "draft.yml", ".karajan/kj.config.yml");
    expect(check().status).toBe(1);
  });

  // HU-3530: the hooks of kj apply only to someone who has kj; without it the check is skipped, visibly.
  it("skips the check with a notice when kj is not installed", () => {
    stageConfig("sonarqube:\n  host: h\n");
    const res = check(false, datePath(repo, "2026-12-22T12:00:00Z"));
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/skipped.*kj is not installed/);
  });
});
