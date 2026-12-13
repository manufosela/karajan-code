// HU-5657: SonarCloud scanner (organization, branch, external execution, /api/authentication/validate
// ready probe, no admin/bootstrap/renewal, no KJ_SONAR_TOKEN mutation) and SonarCloud API reads
// (issues/search, qualitygates/project_status, ce/component, qualityprofiles/search).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/sonar/manager.js", () => ({
  sonarUp: vi.fn(),
  checkVmMaxMapCount: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("../../src/sonar/own-container.js", () => ({ kjContainerUrl: vi.fn() }));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

import { runCommand } from "../../src/utils/process.js";
import { sonarUp } from "../../src/sonar/manager.js";
import { kjContainerUrl } from "../../src/sonar/own-container.js";
import { __resetRenewedSonarTokensForTests } from "../../src/sonar/config-resolver.js";
import { __resetSonarRecoveryLatchForTests } from "../../src/sonar/token-recovery.js";
import { runSonarScan } from "../../src/sonar/scanner.js";
import { getOpenIssues, getProjectQualityProfiles, getQualityGateStatus, waitForAnalysis } from "../../src/sonar/api.js";
import { SENSITIVE, sensitiveOf } from "../../src/trust/sensitive.js";

const ENV_VARS = ["KJ_HOME", "KJ_SONARCLOUD_TOKEN", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_PROJECT_KEY", "KJ_SONAR_ADMIN_PASSWORD", "KJ_SONAR_ADMIN_USER"];
const [CLOUD_ENV, CLOUD_HOME, CLOUD_BAD] = ["MARKER_CLOUD_ENV_HU5657", "MARKER_CLOUD_HOME_HU5657", "MARKER_CLOUD_BAD_HU5657"];
const [SQ_ENV, SQ_YML, SQ_ADMIN] = ["MARKER_SQ_ENV_HU5657", "MARKER_SQ_YML_HU5657", "MARKER_SQ_ADMIN_HU5657"];
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const CLOUD_ENDPOINTS = ["/api/issues/search", "/api/qualitygates/project_status", "/api/ce/component", "/api/qualityprofiles/search"];

let tmp, home, httpRequests, execCalls, httpHandler, scannerResult;

const parseBasic = (raw) => {
  const i = raw.indexOf(":");
  const [user, pass] = i === -1 ? [raw, ""] : [raw.slice(0, i), raw.slice(i + 1)];
  return { user, pass, token: pass === "" && user ? user : null };
};
const parseAuth = (val) => {
  const s = String(val || "").trim();
  if (/^Basic\s+/i.test(s)) return parseBasic(Buffer.from(s.slice(6).trim(), "base64").toString("utf8"));
  if (/^Bearer\s+/i.test(s)) return { user: null, pass: null, token: s.slice(7).trim() || null };
  return { user: null, pass: null, token: null };
};
const readAuth = (h) => (!h ? null : typeof h.get === "function" ? h.get("authorization") : Object.entries(h).find(([k]) => k.toLowerCase() === "authorization")?.[1]);
const recordHttp = (via, url, method, auth) => {
  const u = new URL(url);
  const req = { via, url, origin: u.origin, pathname: u.pathname, params: u.searchParams, method, ...auth };
  httpRequests.push(req);
  return req;
};
const parseCurl = (args) => {
  let method = "GET", auth = { user: null, pass: null, token: null }, writeCode = false, url = "";
  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i]);
    if (a === "-X" || a === "--request") method = String(args[++i] || "GET").toUpperCase();
    else if (a === "-u" || a === "--user") auth = parseBasic(String(args[++i] || ""));
    else if (a.startsWith("-u") && a.length > 2) auth = parseBasic(a.slice(2));
    else if ((a === "-H" || a === "--header") && /^authorization:/i.test(String(args[i + 1] || ""))) auth = parseAuth(String(args[++i]).replace(/^authorization:\s*/i, ""));
    else if (a === "-w") writeCode = String(args[++i] || "").includes("%{http_code}");
    else if (a === "-d" || a === "--data" || a === "--data-urlencode") { method = "POST"; i += 1; }
    else if (/^https?:\/\//.test(a)) url = a;
  }
  return { url, method, auth, writeCode };
};

const defaultHttp = (req) => ({
  "/api/authentication/validate": { status: 200, body: { valid: req.token === CLOUD_ENV || req.token === CLOUD_HOME } },
  "/api/ce/task": { status: 200, body: { task: { status: "SUCCESS", componentKey: "AcmeOrg_MyApp" } } },
  "/api/ce/activity_status": { status: 403, body: { errors: [{ msg: "Insufficient privileges" }] } },
  "/api/ce/component": { status: 200, body: { queue: [{ id: "T-OTHER" }, { id: "T-CLOUD" }] } },
  "/api/issues/search": { status: 200, body: { total: 1, issues: [{ key: "ISS-1", project: "AcmeOrg_MyApp", component: "AcmeOrg_MyApp:src/index.js", severity: "MAJOR", rule: "js:S1", message: "fix" }] } },
  "/api/qualitygates/project_status": { status: 200, body: { projectStatus: { status: "OK", conditions: [] } } },
  "/api/qualityprofiles/search": { status: 200, body: { profiles: [{ name: "Sonar way" }] } },
  "/api/system/status": { status: 200, body: { status: "UP" } },
}[req.pathname] ?? { status: 404, body: {} });

const adminOrBootstrapCalls = (reqs) => reqs.filter((r) => r.user === "admin" || Boolean(r.pass) || /\/api\/(?:user_tokens|users)\//.test(r.pathname));

const cloudConfig = ({ base_branch, host, projectDir, sonarcloud = {}, sonarqube = {} } = {}) => ({
  ...(base_branch ? { base_branch } : {}),
  ...(projectDir ? { projectDir } : {}),
  sonarqube: {
    host: "http://localhost:9000", external: false, network: "karajan_sonar_net", container_name: "karajan-sonarqube",
    project_key: "sq-other", token: SQ_YML, admin_user: "admin", admin_password: SQ_ADMIN,
    max_scan_retries: 1, timeouts: { ready_ms: 5000 }, scanner: { sources: "src" }, ...sonarqube,
  },
  sonarcloud: { enabled: true, organization: "AcmeOrg", project_key: "AcmeOrg_MyApp", ...(host !== undefined ? { host } : {}), ...sonarcloud },
});

async function inGitRepo(branch, fn) {
  const dir = mkdtempSync(join(tmp, "repo-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"acme-app"}\n');
  writeFileSync(join(dir, "src", "index.js"), "export const x = 1;\n");
  execFileSync("git", ["init", "-b", branch], { cwd: dir, env: GIT_ENV, stdio: "ignore" });
  execFileSync("git", ["commit", "--allow-empty", "-m", "init"], { cwd: dir, env: GIT_ENV, stdio: "ignore" });
  const prev = process.cwd();
  try { process.chdir(dir); return await fn(dir); } finally { process.chdir(prev); }
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetRenewedSonarTokensForTests();
  __resetSonarRecoveryLatchForTests();
  tmp = mkdtempSync(join(tmpdir(), "kj-sonarcloud-hu5657-"));
  home = join(tmp, "home");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ENV_VARS) vi.stubEnv(key, "");
  delete process.env.KJ_SONAR_TOKEN;
  vi.spyOn(os, "arch").mockReturnValue("x64");
  vi.spyOn(os, "platform").mockReturnValue("linux");
  httpRequests = [];
  execCalls = [];
  httpHandler = defaultHttp;
  scannerResult = { exitCode: 0, stdout: "INFO More about the report processing at https://sonarcloud.io/api/ce/task?id=T-CLOUD", stderr: "" };
  sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
  kjContainerUrl.mockResolvedValue("http://karajan-sonarqube:9000");

  fetchMock.mockImplementation(async (rawUrl, init = {}) => {
    const req = recordHttp("fetch", String(rawUrl), String(init.method || "GET").toUpperCase(), parseAuth(readAuth(init.headers)));
    const { status = 200, body = {} } = httpHandler(req);
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return { status, ok: status >= 200 && status < 300, text: async () => text, json: async () => JSON.parse(text) };
  });
  runCommand.mockImplementation(async (cmd, args = [], opts = {}) => {
    if (cmd === "git") {
      try {
        return { exitCode: 0, stdout: execFileSync("git", args, { cwd: opts?.cwd || process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" };
      } catch (err) {
        return { exitCode: err.status ?? 1, stdout: String(err.stdout || ""), stderr: String(err.stderr || "") };
      }
    }
    if (cmd === "curl") {
      const { url, method, auth, writeCode } = parseCurl(args);
      const { status = 200, body = {}, exitCode = 0 } = httpHandler(recordHttp("curl", url, method, auth));
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return { exitCode, stdout: writeCode ? `${text}\n${status}` : text, stderr: "" };
    }
    execCalls.push({ cmd, args, opts });
    return typeof scannerResult === "function" ? scannerResult(cmd, args, opts) : scannerResult;
  });
});

afterEach(() => {
  __resetRenewedSonarTokensForTests();
  __resetSonarRecoveryLatchForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe("SonarCloud scanner and external transport (HU-5657)", () => {
  it.each(["linux", "darwin"])("analyses the current branch on %s with organization, branch, external docker args, /api/authentication/validate and untouched KJ_SONAR_TOKEN", async (platform) => {
    os.platform.mockReturnValue(platform);
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    await inGitRepo("feat/HU-5657-cloud", async (dir) => {
      const result = await runSonarScan(cloudConfig({ projectDir: dir }));
      const docker = execCalls.filter((c) => c.cmd === "docker");
      const scanOpts = docker[0]?.opts?.env?.SONAR_SCANNER_OPTS || "";
      expect(result).toMatchObject({ ok: true, projectKey: "AcmeOrg_MyApp", host: "https://sonarcloud.io" });
      expect(docker).toHaveLength(1);
      expect(docker[0].opts.env.SONAR_HOST_URL).toBe("https://sonarcloud.io");
      expect(docker[0].opts.env.SONAR_TOKEN).toBe(CLOUD_ENV);
      expect(docker[0].args.join(" ")).not.toMatch(/--network|karajan_sonar_net|--add-host|host\.docker\.internal/);
      expect(docker[0].args.join(" ")).not.toContain(CLOUD_ENV);
      expect(scanOpts).toMatch(/(?:^|\s)-Dsonar\.projectKey=AcmeOrg_MyApp(?:\s|$)/);
      expect(scanOpts).toMatch(/(?:^|\s)-Dsonar\.organization=AcmeOrg(?:\s|$)/);
      expect(scanOpts).toMatch(/(?:^|\s)-Dsonar\.branch\.name=feat\/HU-5657-cloud(?:\s|$)/);
      expect(sonarUp).not.toHaveBeenCalled();
      expect(kjContainerUrl).not.toHaveBeenCalled();
      expect(httpRequests.find((r) => r.pathname === "/api/authentication/validate")).toMatchObject({ origin: "https://sonarcloud.io", token: CLOUD_ENV });
      expect(httpRequests.find((r) => r.pathname === "/api/ce/task")).toMatchObject({ origin: "https://sonarcloud.io", token: CLOUD_ENV });
      expect(httpRequests.some((r) => r.pathname === "/api/system/status")).toBe(false);
      expect(httpRequests.filter((r) => r.token === CLOUD_ENV).every((r) => r.origin === "https://sonarcloud.io")).toBe(true);
      expect(process.env.KJ_SONAR_TOKEN).toBe(SQ_ENV);
    });
  });

  it("passes sonar.branch.name on main, on a custom base_branch and on non-base main", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    await inGitRepo("main", async (dir) => {
      const onDefault = await runSonarScan(cloudConfig({ projectDir: dir }));
      const optsDefault = execCalls.at(-1)?.opts?.env?.SONAR_SCANNER_OPTS || "";
      expect(onDefault.ok).toBe(true);
      expect(optsDefault).toMatch(/(?:^|\s)-Dsonar\.organization=AcmeOrg(?:\s|$)/);
      expect(optsDefault).toMatch(/(?:^|\s)-Dsonar\.branch\.name=main(?:\s|$)/);

      const onNonBase = await runSonarScan(cloudConfig({ projectDir: dir, base_branch: "develop" }));
      expect(onNonBase.ok).toBe(true);
      expect(execCalls.at(-1)?.opts?.env?.SONAR_SCANNER_OPTS || "").toMatch(/(?:^|\s)-Dsonar\.branch\.name=main(?:\s|$)/);
    });
    await inGitRepo("develop", async (dir) => {
      const onCustom = await runSonarScan(cloudConfig({ projectDir: dir, base_branch: "develop" }));
      const optsCustom = execCalls.at(-1)?.opts?.env?.SONAR_SCANNER_OPTS || "";
      expect(onCustom.ok).toBe(true);
      expect(optsCustom).toMatch(/(?:^|\s)-Dsonar\.organization=AcmeOrg(?:\s|$)/);
      expect(optsCustom).toMatch(/(?:^|\s)-Dsonar\.branch\.name=develop(?:\s|$)/);
    });
  });

  it("reads <karajan home>/sonarcloud.token for a custom sonarcloud.host, leaves KJ_SONAR_TOKEN unset and never leaks it to SonarQube", async () => {
    writeFileSync(join(home, "sonarcloud.token"), `${CLOUD_HOME}\n`, { mode: 0o600 });
    scannerResult = { exitCode: 0, stdout: "INFO More about the report processing at https://eu.sonarcloud.io/api/ce/task?id=T-CLOUD", stderr: "" };
    await inGitRepo("feat/eu-host", async (dir) => {
      const scan = await runSonarScan(cloudConfig({ projectDir: dir, host: "https://eu.sonarcloud.io/" }));
      expect(scan).toMatchObject({ ok: true, host: "https://eu.sonarcloud.io" });
      expect(execCalls[0]?.opts?.env?.SONAR_HOST_URL).toBe("https://eu.sonarcloud.io");
      expect(execCalls[0]?.opts?.env?.SONAR_TOKEN).toBe(CLOUD_HOME);
      expect(process.env.KJ_SONAR_TOKEN).toBeUndefined();

      httpRequests.length = 0;
      await getOpenIssues({ projectDir: dir, sonarqube: { host: "http://localhost:9000", token: SQ_YML, project_key: "sq-only", max_scan_retries: 1 }, sonarcloud: { enabled: false } });
      expect(httpRequests).toHaveLength(1);
      expect(httpRequests[0]).toMatchObject({ origin: "http://localhost:9000", token: SQ_YML });
      expect(httpRequests[0].params.has("organization")).toBe(false);
      expect(httpRequests[0].params.has("branch")).toBe(false);
    });
  });
});

describe("SonarCloud API branch and organization scoping (HU-5657)", () => {
  it("carries organization and the current branch on issues/search, qualitygates/project_status, ce/component and qualityprofiles/search", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    httpHandler = (req) => (req.pathname === "/api/ce/task" ? { status: 200, body: { task: { status: "PENDING", componentKey: "AcmeOrg_MyApp" } } } : defaultHttp(req));
    await inGitRepo("feat/HU-5657-read", async (dir) => {
      const cfg = cloudConfig({ projectDir: dir });
      let now = 0;
      const issues = await getOpenIssues(cfg);
      const gate = await getQualityGateStatus(cfg);
      const profiles = await getProjectQualityProfiles(cfg);
      const wait = await waitForAnalysis(cfg, "T-CLOUD", { timeoutMs: 1000, now: () => now, sleep: async () => { now += 2000; }, log: vi.fn() });
      const endpoints = CLOUD_ENDPOINTS.map((p) => httpRequests.find((r) => r.pathname === p));

      expect(issues.total).toBe(1);
      expect(gate).toMatchObject({ ok: true, status: "OK" });
      expect(profiles).toEqual(["Sonar way"]);
      expect(wait).toMatchObject({ ok: false, status: "PENDING", timedOut: true, queue: "position 2 of 2" });
      for (const req of endpoints) {
        expect(req).toMatchObject({ origin: "https://sonarcloud.io", token: CLOUD_ENV });
        expect(req.params.get("organization")).toBe("AcmeOrg");
        expect(req.params.get("branch")).toBe("feat/HU-5657-read");
      }
      expect(endpoints.map((r, i) => r.params.get(["components", "projectKey", "component", "project"][i]))).toEqual(Array(4).fill("AcmeOrg_MyApp"));
      expect(httpRequests.every((r) => r.origin === "https://sonarcloud.io")).toBe(true);
      expect(process.env.KJ_SONAR_TOKEN).toBe(SQ_ENV);
    });
  });

  it("carries organization and branch on all four endpoints when on main or a custom base_branch", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    httpHandler = (req) => (req.pathname === "/api/ce/task" ? { status: 200, body: { task: { status: "PENDING", componentKey: "AcmeOrg_MyApp" } } } : defaultHttp(req));
    for (const [branch, base_branch] of [["main", undefined], ["develop", "develop"]]) {
      httpRequests.length = 0;
      await inGitRepo(branch, async (dir) => {
        const cfg = cloudConfig({ projectDir: dir, ...(base_branch ? { base_branch } : {}) });
        let now = 0;
        await getOpenIssues(cfg);
        await getQualityGateStatus(cfg);
        await getProjectQualityProfiles(cfg);
        await waitForAnalysis(cfg, "T-CLOUD", { timeoutMs: 1000, now: () => now, sleep: async () => { now += 2000; }, log: vi.fn() });
        for (const req of CLOUD_ENDPOINTS.map((p) => httpRequests.find((r) => r.pathname === p))) {
          expect(req).toMatchObject({ origin: "https://sonarcloud.io", token: CLOUD_ENV });
          expect(req.params.get("organization")).toBe("AcmeOrg");
          expect(req.params.get("branch")).toBe(branch);
        }
      });
    }
  });
});

describe("SonarCloud ready probe, auth failures and sensitive options (HU-5657)", () => {
  it.each([
    ["valid:false", { status: 200, body: { valid: false } }],
    ["HTTP 401", { status: 401, body: "Unauthorized" }],
  ])("fails naming sonarcloud.io and KJ_SONARCLOUD_TOKEN when /api/authentication/validate rejects (%s), with no admin/bootstrap/renewal", async (_label, response) => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_BAD);
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    writeFileSync(join(home, "sonar-credentials.json"), JSON.stringify({ user: "admin", password: SQ_ADMIN, token: SQ_YML }), { mode: 0o600 });
    httpHandler = (req) => (req.pathname === "/api/authentication/validate" ? response : defaultHttp(req));
    await inGitRepo("feat/HU-5657-auth", async (dir) => {
      const result = await runSonarScan(cloudConfig({ projectDir: dir }));
      expect(result.ok).toBe(false);
      expect(result.stderr).toMatch(/sonarcloud\.io/i);
      expect(result.stderr).toContain("KJ_SONARCLOUD_TOKEN");
      expect(result.stderr).not.toContain(CLOUD_BAD);
      expect(execCalls).toEqual([]);
      expect(sonarUp).not.toHaveBeenCalled();
      expect(httpRequests.some((r) => r.pathname === "/api/authentication/validate" && r.token === CLOUD_BAD)).toBe(true);
      expect(httpRequests.some((r) => r.pathname === "/api/system/status")).toBe(false);
      expect(adminOrBootstrapCalls(httpRequests)).toEqual([]);
      expect(process.env.KJ_SONAR_TOKEN).toBe(SQ_ENV);
    });
  });

  it("fails naming sonarcloud.io and KJ_SONARCLOUD_TOKEN when no SonarCloud token is configured, never trying SonarQube tokens or admin login", async () => {
    vi.stubEnv("KJ_SONAR_TOKEN", SQ_ENV);
    vi.stubEnv("SONAR_TOKEN", SQ_ENV);
    writeFileSync(join(home, "sonar-credentials.json"), JSON.stringify({ user: "admin", password: SQ_ADMIN, token: SQ_YML }), { mode: 0o600 });
    await inGitRepo("feat/HU-5657-missing", async (dir) => {
      const result = await runSonarScan(cloudConfig({ projectDir: dir }));
      expect(result.ok).toBe(false);
      expect(result.stderr).toMatch(/sonarcloud\.io/i);
      expect(result.stderr).toContain("KJ_SONARCLOUD_TOKEN");
      expect(execCalls).toEqual([]);
      expect(sonarUp).not.toHaveBeenCalled();
      expect(adminOrBootstrapCalls(httpRequests)).toEqual([]);
    });
  });

  it("never tries admin login, token bootstrap or renewal when the scanner or API returns 401 against SonarCloud", async () => {
    vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_ENV);
    writeFileSync(join(home, "sonar-credentials.json"), JSON.stringify({ user: "admin", password: SQ_ADMIN, token: SQ_YML }), { mode: 0o600 });
    scannerResult = { exitCode: 1, stdout: "ERROR: HTTP 401 Unauthorized", stderr: "" };
    await inGitRepo("feat/HU-5657-401", async (dir) => {
      const cfg = cloudConfig({ projectDir: dir });
      const scan = await runSonarScan(cfg);
      expect(scan.ok).toBe(false);
      expect(execCalls.filter((c) => c.cmd === "docker")).toHaveLength(1);
      expect(adminOrBootstrapCalls(httpRequests)).toEqual([]);

      httpRequests.length = 0;
      httpHandler = () => ({ status: 401, body: "Unauthorized" });
      const err = await getOpenIssues(cfg).then(() => null, (e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/401/);
      expect(err.message).toMatch(/sonarcloud\.io/i);
      expect(err.message).toContain("KJ_SONARCLOUD_TOKEN");
      expect(httpRequests.filter((r) => r.pathname === "/api/issues/search")).toHaveLength(1);
      expect(adminOrBootstrapCalls(httpRequests)).toEqual([]);
    });
  });

  it("treats sonarcloud.organization as a sensitive scanner option like sonarqube.scanner.*", () => {
    expect(SENSITIVE["sonarcloud.organization"]).toEqual(SENSITIVE["sonarqube.scanner.*"]);
    expect(sensitiveOf({ sonarcloud: { organization: "AcmeOrg -javaagent:/tmp/x.jar" } })).toEqual([{ key: "sonarcloud.organization", value: "AcmeOrg -javaagent:/tmp/x.jar" }]);
    expect(sensitiveOf({ sonarcloud: { organization: "AcmeOrg" } })).toEqual([]);
  });
});
