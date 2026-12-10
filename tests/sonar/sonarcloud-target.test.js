// HU-5656: SonarCloud target resolution (host, organization, verbatim project key),
// isolated token resolution (KJ_SONARCLOUD_TOKEN or <karajan home>/sonarcloud.token 0600, never yml or SonarQube),
// and moving sonarcloud.token out of ymls with updated advice texts.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({
  runCommand: vi.fn(),
}));

import { runCommand } from "../../src/utils/process.js";
import { getConfigPath, getLocalConfigPath, getProjectConfigPath, loadConfig, writeConfig } from "../../src/config/loader.js";
import { checkSecretsCommand, secretAdvice } from "../../src/config/secrets.js";
import {
  __resetRenewedSonarTokensForTests,
  rememberRenewedToken,
  resolveSonarHost,
  resolveSonarTarget,
  resolveSonarToken,
  resolveSonarTokenAsync,
} from "../../src/sonar/config-resolver.js";
import { migrateHomeSecrets, migrateProjectSecrets } from "../../src/sonar/migrate-secrets.js";
import { resolveSonarProjectKey } from "../../src/sonar/project-key.js";

const ENV_VARS = ["KJ_HOME", "KJ_SONARCLOUD_TOKEN", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_PROJECT_KEY", "KJ_SONAR_ADMIN_PASSWORD"];
const CLOUD_ENV = "MARKER_CLOUD_ENV";
const CLOUD_HOME = "MARKER_CLOUD_HOME";
const CLOUD_YML = "MARKER_CLOUD_YML";
const CLOUD_OTHER = "MARKER_CLOUD_OTHER";
const SQ_ENV = "MARKER_SQ_ENV";
const SQ_YML = "MARKER_SQ_YML";
const SQ_CREDS = "MARKER_SQ_CREDS";
const SQ_FILE = "MARKER_SQ_FILE";
const SQ_RENEWED = "MARKER_SQ_RENEWED";
const SONAR_FALLBACK = "MARKER_SONAR_FALLBACK";
const YML_MOVE = /kj\.config\.local\.yml|~\/\.karajan\/kj\.config\.yml|(?:move|put|write|store|save|set)\b[^\n]*\.ya?ml\b/i;

let tmp, home, repo;
const cloudTokenPath = () => join(home, "sonarcloud.token");
const credsPath = () => join(home, "sonar-credentials.json");
const readCloudToken = () => (existsSync(cloudTokenPath()) ? readFileSync(cloudTokenPath(), "utf8").trim() : null);

beforeEach(() => {
  vi.clearAllMocks();
  __resetRenewedSonarTokensForTests();
  tmp = mkdtempSync(join(tmpdir(), "kj-sonarcloud-hu5656-"));
  home = join(tmp, "home");
  repo = join(tmp, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(repo, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ENV_VARS) vi.stubEnv(key, "");
});

afterEach(() => {
  __resetRenewedSonarTokensForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("resolveSonarTarget & resolveSonarProjectKey — SonarCloud target (HU-5656)", () => {
  it("resolves a cloud target with default host https://sonarcloud.io, organization and verbatim projectKey without running git", async () => {
    expect(typeof resolveSonarTarget).toBe("function");
    const exactKey = "MyOrg_My-Service.API:Main";
    const config = {
      sonarqube: { host: "http://localhost:9000", project_key: "sq-other" },
      sonarcloud: { enabled: true, organization: "MyOrg", project_key: exactKey },
    };
    const target = await resolveSonarTarget(config);
    expect(target).toEqual({
      kind: "cloud",
      host: "https://sonarcloud.io",
      organization: "MyOrg",
      projectKey: exactKey,
    });
    expect(await resolveSonarProjectKey(config)).toBe(exactKey);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("uses the configured sonarcloud.host (stripping trailing slashes) and falls back to https://sonarcloud.io when empty", async () => {
    expect(typeof resolveSonarTarget).toBe("function");
    const custom = await resolveSonarTarget({
      sonarcloud: { enabled: true, host: "https://eu.sonarcloud.io///", organization: "AcmeOrg", project_key: "AcmeOrg_Web" },
    });
    const emptyHost = await resolveSonarTarget({
      sonarcloud: { enabled: true, host: "", organization: "AcmeOrg", project_key: "AcmeOrg_Web" },
    });
    expect(custom).toEqual({ kind: "cloud", host: "https://eu.sonarcloud.io", organization: "AcmeOrg", projectKey: "AcmeOrg_Web" });
    expect(emptyHost.host).toBe("https://sonarcloud.io");
  });

  it("keeps explicit options.projectKey verbatim for SonarCloud without lowercasing or rewriting characters", async () => {
    expect(typeof resolveSonarTarget).toBe("function");
    const rawKey = "Upper_Case-Key.V2:Branch";
    const config = { sonarcloud: { enabled: true, organization: "AcmeOrg" } };
    const target = await resolveSonarTarget(config, { projectKey: rawKey });
    expect(target.projectKey).toBe(rawKey);
    expect(await resolveSonarProjectKey(config, { projectKey: rawKey })).toBe(rawKey);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "", "   "])("fails naming sonarcloud.organization when organization is %j", async (organization) => {
    expect(typeof resolveSonarTarget).toBe("function");
    const config = { sonarcloud: { enabled: true, organization, project_key: "AcmeOrg_Repo" } };
    await expect(resolveSonarTarget(config)).rejects.toThrow(/sonarcloud\.organization/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "", "   "])("fails naming sonarcloud.project_key when project_key is %j, ignoring sonarqube/env/git remote", async (projectKey) => {
    expect(typeof resolveSonarTarget).toBe("function");
    vi.stubEnv("KJ_SONAR_PROJECT_KEY", "env-sq-key");
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "git@github.com:Acme/Repo.git\n", stderr: "" });
    const config = {
      sonarqube: { project_key: "sq-project-key" },
      sonarcloud: { enabled: true, organization: "AcmeOrg", project_key: projectKey },
    };
    await expect(resolveSonarTarget(config)).rejects.toThrow(/sonarcloud\.project_key/);
    await expect(resolveSonarProjectKey(config)).rejects.toThrow(/sonarcloud\.project_key/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("keeps SonarQube target and project key resolution unchanged when sonarcloud.enabled is false or omitted", async () => {
    expect(typeof resolveSonarTarget).toBe("function");
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "git@github.com:Acme/Repo.git\n", stderr: "" });
    const disabledConfig = {
      sonarqube: { host: "http://host.docker.internal:9000/" },
      sonarcloud: { enabled: false, host: "https://eu.sonarcloud.io", organization: "AcmeOrg", project_key: "AcmeOrg_Ignored" },
    };
    const derived = await resolveSonarTarget(disabledConfig);
    expect(derived).toMatchObject({ kind: "sonarqube", host: resolveSonarHost("http://host.docker.internal:9000/") });
    expect(derived.projectKey).toMatch(/^kj-repo-[a-f0-9]{12}$/);
    expect(derived.organization ?? null).toBeNull();

    const explicit = await resolveSonarTarget({ sonarqube: { project_key: "My Upper Key" } });
    expect(explicit).toMatchObject({ kind: "sonarqube", host: "http://localhost:9000", projectKey: "my-upper-key" });
    expect(explicit.organization ?? null).toBeNull();
  });
});

describe("resolveSonarToken — SonarCloud token isolation (HU-5656)", () => {
  const cloudConfig = (extra = {}) => ({
    sonarcloud: { enabled: true, organization: "AcmeOrg", project_key: "AcmeOrg_Repo", ...extra },
  });

  it("prefers KJ_SONARCLOUD_TOKEN over <karajan home>/sonarcloud.token", async () => {
    writeFileSync(cloudTokenPath(), `${CLOUD_HOME}\n`, { mode: 0o600 });
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    expect(resolveSonarToken(cloudConfig())).toBe(CLOUD_ENV);
    expect(await resolveSonarTokenAsync(cloudConfig())).toBe(CLOUD_ENV);
  });

  it("reads <karajan home>/sonarcloud.token when KJ_SONARCLOUD_TOKEN is unset and treats an empty file as null", async () => {
    writeFileSync(cloudTokenPath(), "   \n", { mode: 0o600 });
    expect(resolveSonarToken(cloudConfig())).toBeNull();
    writeFileSync(cloudTokenPath(), `  ${CLOUD_HOME}\n`, { mode: 0o600 });
    expect(resolveSonarToken(cloudConfig())).toBe(CLOUD_HOME);
    expect(await resolveSonarTokenAsync(cloudConfig())).toBe(CLOUD_HOME);
  });

  it("never reads sonarcloud.token or sonarqube.token from yml, nor KJ_SONAR_TOKEN, SONAR_TOKEN, SonarQube home files or renewed tokens", async () => {
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    vi.stubEnv("SONAR_TOKEN", SONAR_FALLBACK);
    writeFileSync(credsPath(), JSON.stringify({ token: SQ_CREDS }), { mode: 0o600 });
    writeFileSync(join(home, "sonar.token"), `${SQ_FILE}\n`, { mode: 0o600 });
    rememberRenewedToken("http://localhost:9000", SQ_RENEWED);
    rememberRenewedToken("https://sonarcloud.io", SQ_RENEWED);

    writeFileSync(
      getConfigPath(),
      `sonarqube:\n  token: ${SQ_YML}\nsonarcloud:\n  enabled: true\n  organization: AcmeOrg\n  project_key: AcmeOrg_Repo\n  token: ${CLOUD_YML}\n`,
    );
    const { config } = await loadConfig(repo);
    expect(config.sonarcloud.token).toBe(CLOUD_YML);
    expect(resolveSonarToken(config)).toBeNull();
    expect(await resolveSonarTokenAsync(config)).toBeNull();
  });

  it("leaves SonarQube token resolution unchanged and never leaks KJ_SONARCLOUD_TOKEN or sonarcloud.token into SonarQube", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    writeFileSync(cloudTokenPath(), `${CLOUD_HOME}\n`, { mode: 0o600 });
    const sqDisabled = { sonarcloud: { enabled: false, token: CLOUD_YML } };
    expect(resolveSonarToken(sqDisabled)).toBeNull();
    expect(await resolveSonarTokenAsync(sqDisabled)).toBeNull();

    writeFileSync(join(home, "sonar.token"), `${SQ_FILE}\n`, { mode: 0o600 });
    expect(resolveSonarToken(sqDisabled)).toBe(SQ_FILE);
    writeFileSync(credsPath(), JSON.stringify({ token: SQ_CREDS }), { mode: 0o600 });
    expect(resolveSonarToken(sqDisabled)).toBe(SQ_CREDS);
    expect(resolveSonarToken({ ...sqDisabled, sonarqube: { token: SQ_YML } })).toBe(SQ_YML);
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    expect(resolveSonarToken({ ...sqDisabled, sonarqube: { token: SQ_YML } })).toBe(SQ_ENV);
  });
});

describe("sonarcloud.token migration, writeConfig and advice (HU-5656)", () => {
  it("writeConfig moves global sonarcloud.token into <karajan home>/sonarcloud.token (0600), strips the yml and keeps SonarQube files untouched", async () => {
    writeFileSync(cloudTokenPath(), `${CLOUD_OTHER}\n`);
    chmodSync(cloudTokenPath(), 0o644);
    const globalYml = getConfigPath();
    const res = await writeConfig(globalYml, {
      coder: "claude",
      sonarcloud: { enabled: true, organization: "AcmeOrg", project_key: "AcmeOrg_Repo", token: CLOUD_YML },
    });
    const raw = readFileSync(globalYml, "utf8");
    expect(res).toEqual({ strippedSecrets: ["sonarcloud.token"], notKeptSecrets: [] });
    expect(yaml.load(raw).sonarcloud).toEqual({ enabled: true, organization: "AcmeOrg", project_key: "AcmeOrg_Repo" });
    expect(raw).not.toContain(CLOUD_YML);
    expect(readCloudToken()).toBe(CLOUD_YML);
    if (process.platform !== "win32") expect(statSync(cloudTokenPath()).mode & 0o777).toBe(0o600);
    expect(existsSync(credsPath())).toBe(false);
    expect(existsSync(join(home, "sonar.token"))).toBe(false);
    expect(resolveSonarToken({ sonarcloud: { enabled: true } })).toBe(CLOUD_YML);
    expect(resolveSonarToken({})).toBeNull();
  });

  it("writeConfig follows env-outranking on global yml and ADR 0078 on repo ymls for sonarcloud.token", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    await writeConfig(getConfigPath(), { sonarcloud: { organization: "AcmeOrg", token: CLOUD_HOME } });
    expect(readCloudToken()).toBe(CLOUD_HOME);

    const globalBlocked = await writeConfig(getConfigPath(), { sonarcloud: { organization: "AcmeOrg", token: CLOUD_OTHER } });
    expect(globalBlocked).toEqual({ strippedSecrets: ["sonarcloud.token"], notKeptSecrets: ["sonarcloud.token"] });
    expect(readCloudToken()).toBe(CLOUD_HOME);

    vi.stubEnv("KJ_SONARCLOUD_TOKEN", "");
    const projectYml = getProjectConfigPath(repo);
    const repoDiff = await writeConfig(projectYml, { sonarcloud: { organization: "AcmeOrg", token: CLOUD_OTHER } });
    expect(repoDiff).toEqual({ strippedSecrets: [], notKeptSecrets: ["sonarcloud.token"] });
    expect(yaml.load(readFileSync(projectYml, "utf8")).sonarcloud.token).toBe(CLOUD_OTHER);
    expect(readCloudToken()).toBe(CLOUD_HOME);

    const repoSame = await writeConfig(projectYml, { sonarcloud: { organization: "AcmeOrg", token: CLOUD_HOME } });
    expect(repoSame).toEqual({ strippedSecrets: ["sonarcloud.token"], notKeptSecrets: [] });
    expect(yaml.load(readFileSync(projectYml, "utf8")).sonarcloud.token).toBeUndefined();
  });

  it("writeConfig leaves the yml untouched and throws naming sonarcloud.token file (never the value) when home write fails", async () => {
    mkdirSync(cloudTokenPath());
    const globalYml = getConfigPath();
    writeFileSync(globalYml, "coder: claude\n");
    const err = await writeConfig(globalYml, { sonarcloud: { token: CLOUD_YML } }).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain(cloudTokenPath());
    expect(err.message).not.toContain(CLOUD_YML);
    expect(readFileSync(globalYml, "utf8")).toBe("coder: claude\n");
  });

  it("migrateHomeSecrets and migrateProjectSecrets move sonarcloud.token to <karajan home>/sonarcloud.token (0600) with no 'no reader uses it' message", async () => {
    const globalYml = getConfigPath();
    writeFileSync(globalYml, `# global\nsonarcloud:\n  organization: AcmeOrg\n  token: ${CLOUD_YML}\n`);
    const homeLines = await migrateHomeSecrets();
    expect(homeLines).toEqual([`${globalYml}: sonarcloud.token moved to the Karajan home`]);
    expect(homeLines.join("\n")).not.toMatch(/no reader uses it/i);
    expect(readFileSync(globalYml, "utf8")).toBe("# global\nsonarcloud:\n  organization: AcmeOrg\n");
    expect(readCloudToken()).toBe(CLOUD_YML);
    if (process.platform !== "win32") expect(statSync(cloudTokenPath()).mode & 0o777).toBe(0o600);
    expect(existsSync(credsPath())).toBe(false);

    const localYml = getLocalConfigPath(repo);
    const localText = `sonarcloud:\n  token: ${CLOUD_OTHER}\n`;
    writeFileSync(localYml, localText);
    const projLines = await migrateProjectSecrets(repo);
    expect(projLines).toEqual([`${localYml}: sonarcloud.token stays, it differs from the one in effect (ADR 0078)`]);
    expect(readFileSync(localYml, "utf8")).toBe(localText);
    expect(readCloudToken()).toBe(CLOUD_YML);
  });

  it("secretAdvice and checkSecretsCommand advise KJ_SONARCLOUD_TOKEN and Karajan home sonarcloud.token, never 'reads it from nowhere' or SonarQube sources", () => {
    const advice = secretAdvice(["sonarcloud.token"]).join("\n");
    expect(advice).toContain("sonarcloud.token");
    expect(advice).toContain("KJ_SONARCLOUD_TOKEN");
    expect(advice).toMatch(/home/i);
    expect(advice).not.toMatch(/reads it from nowhere|no reader uses it/i);
    expect(advice).not.toMatch(/KJ_SONAR_TOKEN|sonar-credentials\.json|\bsonar\.token\b/);
    expect(YML_MOVE.test(advice)).toBe(false);

    const file = join(tmp, "check.yml");
    writeFileSync(file, `sonarcloud:\n  token: ${CLOUD_YML}\n`);
    const logger = { error: vi.fn() };
    process.exitCode = undefined;
    checkSecretsCommand(file, { logger });
    const out = logger.error.mock.calls.flat().join("\n");
    const code = process.exitCode;
    process.exitCode = undefined;
    expect(code).toBe(1);
    expect(out).toContain("KJ_SONARCLOUD_TOKEN");
    expect(out).toContain("sonarcloud.token");
    expect(out).not.toContain(CLOUD_YML);
    expect(out).not.toMatch(/reads it from nowhere|no reader uses it/i);
  });
});
