// HU-5572 (ADR 0078): the project yml alone is what is in effect above a local kj yml Sonar secret.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath, loadConfig, writeConfig } from "../../src/config/loader.js";
import { resolveSonarTokenAsync } from "../../src/sonar/config-resolver.js";

const MARK_P_T = "MARKER_PROJECT_ONLY_HU5572_T", MARK_L_T = "MARKER_LOCAL_ONLY_HU5572_T";
const HOST = "http://localhost:9000";

let tmp, home, repo;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kj-local-outranking-"));
  home = join(tmp, "home");
  repo = join(tmp, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
  writeFileSync(getConfigPath(), "coder: claude\n");
  writeFileSync(getProjectConfigPath(repo), `sonarqube:\n  token: ${MARK_P_T}\n`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

const credsPath = () => join(home, "sonar-credentials.json");

it("keeps a local yml token that differs from the project yml's when neither global nor home holds one", async () => {
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_L_T } });
  const { config } = await loadConfig(repo);
  expect(result).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarqube.token"] });
  expect(yaml.load(readFileSync(localPath, "utf8")).sonarqube).toEqual({ host: HOST, token: MARK_L_T });
  expect(existsSync(credsPath())).toBe(false);
  expect(await resolveSonarTokenAsync(config)).toBe(MARK_L_T);
});

it("moves a local yml token equal to the project yml's to the home when neither global nor home holds one", async () => {
  const localPath = getLocalConfigPath(repo);
  const result = await writeConfig(localPath, { sonarqube: { host: HOST, token: MARK_P_T } });
  expect(result).toEqual({ strippedSecrets: ["sonarqube.token"], notKeptSecrets: [] });
  expect(yaml.load(readFileSync(localPath, "utf8")).sonarqube).toEqual({ host: HOST });
  expect(JSON.parse(readFileSync(credsPath(), "utf8"))).toEqual({ token: MARK_P_T });
});
