// HU-5567 (ADR 0078): writeConfig leaves a project or local kj yml Sonar secret in its yml when it differs from the one in effect.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath, loadConfig, writeConfig } from "../../src/config/loader.js";
import { resolveSonarCredentials, resolveSonarToken, resolveSonarTokenAsync } from "../../src/sonar/config-resolver.js";

const MARK_G_T = "MARKER_GLOBAL_HU5567_T", MARK_G_P = "MARKER_GLOBAL_HU5567_P";
const MARK_H_T = "MARKER_HOME_HU5567_T", MARK_H_P = "MARKER_HOME_HU5567_P";
const MARK_L_T = "MARKER_LOCAL_HU5567_T", MARK_L_P = "MARKER_LOCAL_HU5567_P";
const MARK_NEW_T = "MARKER_NEW_HU5567_T", MARK_NEW_P = "MARKER_NEW_HU5567_P";
const MARK_P_T = "MARKER_PROJECT_HU5572_T", MARK_P_P = "MARKER_PROJECT_HU5572_P";
const HOST = "http://localhost:9000";

let tmp, home, repo, creds;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kj-diff-secrets-"));
  home = join(tmp, "home");
  repo = join(tmp, "repo");
  creds = join(home, "sonar-credentials.json");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

const readYaml = (file) => yaml.load(readFileSync(file, "utf8"));
const readCreds = () => (existsSync(creds) ? JSON.parse(readFileSync(creds, "utf8")) : null);
const writeGlobal = (content) => writeFileSync(getConfigPath(), content);
const writeProject = (content) => {
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  writeFileSync(getProjectConfigPath(repo), content);
};
const targetFor = (kind) => (kind === "project" ? getProjectConfigPath(repo) : getLocalConfigPath(repo));

it("leaves a local yml token in place when it differs from the global yml token, keeps home unchanged, and resolves it for the repo", async () => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n`);
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_L_T } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token"] });
  expect(readYaml(localPath).sonarqube.token).toBe(MARK_L_T);
  expect(readCreds()).toBeNull();
  expect([resolveSonarToken(config), await resolveSonarTokenAsync(config)]).toEqual([MARK_L_T, MARK_L_T]);
});

it.each(["project", "local"])("leaves a %s yml Sonar secret in place when it differs from the global yml, even when home holds credentials", async (kind) => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n  admin_password: ${MARK_G_P}\n`);
  writeFileSync(creds, JSON.stringify({ token: MARK_L_T, password: MARK_H_P }));
  const target = targetFor(kind);
  const result = await writeConfig(target, { sonarqube: { host: HOST, token: MARK_L_T, admin_password: MARK_L_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token", "sonarqube.admin_password"] });
  expect(readYaml(target).sonarqube).toEqual({ host: HOST, token: MARK_L_T, admin_password: MARK_L_P });
  expect(readCreds()).toEqual({ token: MARK_L_T, password: MARK_H_P });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_L_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_L_P);
});

it.each([
  ["project", "equals global yml"], ["local", "equals global yml"],
  ["project", "equals home"], ["local", "equals home"],
  ["project", "nothing is in effect"], ["local", "nothing is in effect"],
])("moves %s yml Sonar secrets to the home and removes them when %s", async (kind, scenario) => {
  if (scenario === "equals global yml") writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n  admin_password: ${MARK_G_P}\n`);
  if (scenario === "equals home") {
    writeGlobal("coder: claude\n");
    writeFileSync(creds, JSON.stringify({ token: MARK_G_T, password: MARK_G_P }));
  }
  const target = targetFor(kind);
  const result = await writeConfig(target, { sonarqube: { host: HOST, token: MARK_G_T, admin_password: MARK_G_P } });
  expect(result).toEqual({ strippedSecrets: ["sonarqube.token", "sonarqube.admin_password"], notKeptSecrets: [] });
  expect(readYaml(target).sonarqube).toEqual({ host: HOST });
  expect(readCreds()).toEqual({ token: MARK_G_T, password: MARK_G_P });
});

it.each(["project", "local"])("keeps a differing %s yml secret in its yml when global holds none, keeps home unchanged, and names only keys in notKeptSecrets", async (kind) => {
  writeGlobal("coder: claude\n");
  writeFileSync(creds, JSON.stringify({ token: MARK_H_T, password: MARK_H_P }));
  const target = targetFor(kind);
  const result = await writeConfig(target, { sonarqube: { host: HOST, token: MARK_L_T, admin_password: MARK_L_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token", "sonarqube.admin_password"] });
  expect(result.notKeptSecrets.join(",")).not.toMatch(/MARKER_/);
  expect(readYaml(target).sonarqube).toEqual({ host: HOST, token: MARK_L_T, admin_password: MARK_L_P });
  expect(readCreds()).toEqual({ token: MARK_H_T, password: MARK_H_P });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_L_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_L_P);
});

it("decides token and admin_password independently against home files, keeping the differing one in the yml and moving the unset one", async () => {
  writeGlobal("coder: claude\n");
  writeFileSync(join(home, "sonar.token"), MARK_H_T);
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_L_T, admin_password: MARK_L_P } });
  expect(result).toEqual({ strippedSecrets: ["sonarqube.admin_password"], notKeptSecrets: ["sonarqube.token"] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST, token: MARK_L_T });
  expect(readCreds()).toEqual({ password: MARK_L_P });
  expect(await resolveSonarTokenAsync({})).toBe(MARK_H_T);
  expect((await resolveSonarCredentials({})).passwords[0]).toBe(MARK_L_P);
});

it("moves global kj.config.yml Sonar secrets to the home and removes them from the yml even when home holds different values", async () => {
  writeFileSync(creds, JSON.stringify({ token: MARK_H_T, password: MARK_H_P }));
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n`);
  const globalPath = getConfigPath();
  const result = await writeConfig(globalPath, { coder: "claude", sonarqube: { host: HOST, token: MARK_NEW_T, admin_password: MARK_NEW_P } });
  expect(result).toEqual({ strippedSecrets: ["sonarqube.token", "sonarqube.admin_password"], notKeptSecrets: [] });
  expect(readYaml(globalPath).sonarqube).toEqual({ host: HOST });
  expect(readFileSync(globalPath, "utf8")).not.toMatch(/MARKER_/);
  expect(readCreds()).toEqual({ token: MARK_NEW_T, password: MARK_NEW_P });
});

// HU-5572 (ADR 0078): writeConfig judges a local kj yml Sonar secret against the project yml's, else the global's, else the home's.
it("leaves a local yml token in place when global holds A, project holds B and local holds A, and resolves A for the repo", async () => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n`);
  writeProject(`sonarqube:\n  token: ${MARK_P_T}\n`);
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_G_T } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token"] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST, token: MARK_G_T });
  expect(readCreds()).toBeNull();
  expect([resolveSonarToken(config), await resolveSonarTokenAsync(config)]).toEqual([MARK_G_T, MARK_G_T]);
});

it("leaves local yml Sonar secrets in place when they differ from the project yml, even when global holds none and home holds the same values", async () => {
  writeGlobal("coder: claude\n");
  writeProject(`sonarqube:\n  token: ${MARK_P_T}\n  admin_password: ${MARK_P_P}\n`);
  writeFileSync(creds, JSON.stringify({ token: MARK_H_T, password: MARK_H_P }));
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_H_T, admin_password: MARK_H_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token", "sonarqube.admin_password"] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST, token: MARK_H_T, admin_password: MARK_H_P });
  expect(readCreds()).toEqual({ token: MARK_H_T, password: MARK_H_P });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_H_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_H_P);
});

it("moves local yml Sonar secrets to the home and removes them when they equal the project yml's, even when global holds different values", async () => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n  admin_password: ${MARK_G_P}\n`);
  writeProject(`sonarqube:\n  token: ${MARK_P_T}\n  admin_password: ${MARK_P_P}\n`);
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_P_T, admin_password: MARK_P_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: ["sonarqube.token", "sonarqube.admin_password"], notKeptSecrets: [] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST });
  expect(readCreds()).toEqual({ token: MARK_P_T, password: MARK_P_P });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_P_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_P_P);
});

it.each([
  ["global yml", `coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n  admin_password: ${MARK_G_P}\n`, null],
  ["home", "coder: claude\n", { token: MARK_H_T, password: MARK_H_P }],
])("judges local yml Sonar secrets against the %s when the project yml holds no Sonar secret", async (_, globalContent, homeCreds) => {
  writeGlobal(globalContent);
  writeProject(`sonarqube:\n  host: ${HOST}\n`);
  if (homeCreds) writeFileSync(creds, JSON.stringify(homeCreds));
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_L_T, admin_password: MARK_L_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token", "sonarqube.admin_password"] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST, token: MARK_L_T, admin_password: MARK_L_P });
  expect(readCreds()).toEqual(homeCreds);
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_L_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_L_P);
});

it("judges local yml token and admin_password independently against project yml first, then global yml", async () => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n  admin_password: ${MARK_G_P}\n`);
  writeProject(`sonarqube:\n  host: ${HOST}\n  token: ${MARK_P_T}\n`);
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_G_T, admin_password: MARK_G_P } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: ["sonarqube.admin_password"], notKeptSecrets: ["sonarqube.token"] });
  expect(readYaml(localPath).sonarqube).toEqual({ host: HOST, token: MARK_G_T });
  expect(readCreds()).toEqual({ password: MARK_G_P });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_G_T);
  expect((await resolveSonarCredentials(config)).passwords[0]).toBe(MARK_G_P);
});

it("still judges a project yml Sonar secret against the global yml, not its own previous value on disk", async () => {
  writeGlobal(`coder: claude\nsonarqube:\n  token: ${MARK_G_T}\n`);
  writeProject(`sonarqube:\n  token: ${MARK_P_T}\n`);
  const projectPath = getProjectConfigPath(repo);
  const result = await writeConfig(projectPath, { sonarqube: { host: HOST, token: MARK_G_T } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: ["sonarqube.token"], notKeptSecrets: [] });
  expect(readYaml(projectPath).sonarqube).toEqual({ host: HOST });
  expect(readCreds()).toEqual({ token: MARK_G_T });
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_G_T);
});
