import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// KJC-BUG-0156: with a sonar-project.properties in cwd (this repo has one),
// kj's layout opts stand down — these three tests pin the CONFIG-driven layout,
// so they run in a repo WITHOUT the canonical file.
async function inRepoWithoutProperties(fn, { withSrc = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kj-sonar-run-"));
  const prev = process.cwd();
  try {
    if (withSrc) mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package.json"), "{}\n");
    process.chdir(dir);
    await fn();
  } finally {
    process.chdir(prev);
    rmSync(dir, { recursive: true, force: true });
  }
}

vi.mock("../../src/utils/process.js", () => ({
  runCommand: vi.fn()
}));

vi.mock("../../src/sonar/manager.js", () => ({
  sonarUp: vi.fn()
}));

// The wait for the analysis is tested in sonar-api: task DONE is finished, any other is polled.
vi.mock("../../src/sonar/api.js", async (original) => {
  const real = await original();
  return { ...real, waitForAnalysis: (config, id) => (id === "DONE" ? { ok: true, status: "SUCCESS" } : real.waitForAnalysis(config, id)) };
});
const SCANNED = "api/ce/task?id=DONE";
// HU-5657: the other tasks are polled in-process: the server answers whatever sonarGet is given.
vi.mock("../../src/sonar/http.js", () => ({ sonarGet: vi.fn() }));

// The wait for UP is tested in sonar-ready: here ready is whatever sonarUp answers.
vi.mock("../../src/sonar/ready.js", () => ({
  ensureSonarReady: async ({ host }) => {
    const r = await (await import("../../src/sonar/manager.js")).sonarUp(host);
    return { ok: r.exitCode === 0, host: r.reusedHost ?? host, reason: r.stderr };
  }
}));

// The docker inspect behind it is tested in sonar-own-container: here a test says whether the Sonar is kj's.
vi.mock("../../src/sonar/own-container.js", () => ({ kjContainerUrl: vi.fn() }));

vi.mock("../../src/sonar/credentials.js", () => ({
  loadSonarCredentials: vi.fn().mockResolvedValue({ user: null, password: null }),
  saveSonarToken: vi.fn()
}));

// No network: unless a test answers, the server says nothing and the configured token is kept.
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const answers = (...bodies) => bodies.forEach((body) => fetchMock.mockResolvedValueOnce({ status: 200, text: async () => JSON.stringify(body) }));
const created = (token) => ({ token });
const loginOf = (call) => Buffer.from(call[1].headers.Authorization.slice(6), "base64").toString();

const { runCommand } = await import("../../src/utils/process.js");
const { sonarGet } = await import("../../src/sonar/http.js");
const { sonarUp } = await import("../../src/sonar/manager.js");
const { loadSonarCredentials } = await import("../../src/sonar/credentials.js");
const { kjContainerUrl } = await import("../../src/sonar/own-container.js");
const { bareProjectSources, runSonarScan } = await import("../../src/sonar/scanner.js");
const { __resetRenewedSonarTokensForTests } = await import("../../src/sonar/config-resolver.js");

const baseConfig = {
  sonarqube: {
    host: "http://localhost:9000",
    token: "token-123",
    admin_user: "admin",
    admin_password: null,
    scanner: { sources: "src" }
  }
};

describe("[opt-in: sonar] runSonarScan", () => {
  let home;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "kj-sonar-home-"));
    vi.stubEnv("KARAJAN_HOME", home);
    vi.clearAllMocks();
    __resetRenewedSonarTokensForTests();
    fetchMock.mockReset().mockRejectedValue(new Error("no network"));
    sonarGet.mockReset();
    delete process.env.KJ_SONAR_TOKEN;
    // On arm64 the scanner probes for a native sonar-scanner before docker;
    // pin x64 so these tests describe the docker path on every host.
    vi.spyOn(os, "arch").mockReturnValue("x64");
    vi.spyOn(os, "platform").mockReturnValue("linux");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("starts SonarQube service before running scanner", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(baseConfig, "my-key");

    expect(sonarUp).toHaveBeenCalledWith("http://localhost:9000");
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][0]).toBe("docker");
    // Token passed via process env, not CLI args
    const opts = runCommand.mock.calls[0][2];
    expect(opts.env.SONAR_TOKEN).toBe("token-123");
    expect(opts.env.SONAR_SCANNER_OPTS).toContain("-Dsonar.projectKey=my-key");
    // Verify token is NOT in docker args (not visible in ps aux)
    expect(runCommand.mock.calls[0][1].join(" ")).not.toContain("token-123");
    expect(result.projectKey).toBe("my-key");
    expect(result.ok).toBe(true);
    // HU-5657: with SonarCloud enabled the scan goes there, under its key and organization, never SonarQube's key.
    const cloud = await runSonarScan({ ...baseConfig, sonarqube: { ...baseConfig.sonarqube, project_key: "sq-key" }, sonarcloud: { enabled: true, project_key: "Acme_Cloud" } });
    expect(cloud).toMatchObject({ ok: false, projectKey: null });
    expect(cloud.stderr).toContain("sonarcloud.organization");
  });

  it("scans a reused Sonar on its own host and reports it for the issues read", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, reusedHost: "http://localhost:9001" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    const result = await runSonarScan(baseConfig, "my-key");
    expect(result.host).toBe("http://localhost:9001");
    expect(runCommand.mock.calls[0][2].env.SONAR_HOST_URL).toBe("http://localhost:9001");
  });

  // HU-5199: kj's services listen on 127.0.0.1 only. [case, own URL, platform, host, external, scanner URL, network args]
  const gateway = ["--add-host", "host.docker.internal:host-gateway"];
  const OWN = "http://karajan-sonarqube:9000";
  const LOCAL = "http://127.0.0.1:9000";
  const INTERNAL = "http://host.docker.internal:9000";
  it.each([
    ["kj's own container", OWN, "linux", LOCAL, false, OWN, ["--network", "karajan_sonar_net"]],
    ["kj's own container on darwin", OWN, "darwin", LOCAL, false, OWN, ["--network", "karajan_sonar_net"]],
    ["another local server on linux", null, "linux", LOCAL, false, LOCAL, ["--network", "host"]],
    ["a host.docker.internal host on linux", null, "linux", INTERNAL, false, "http://localhost:9000", ["--network", "host"]],
    ["another local server on darwin", null, "darwin", LOCAL, false, INTERNAL, gateway],
    ["another local server on win32", null, "win32", LOCAL, false, INTERNAL, gateway],
    ["a local external server on linux", OWN, "linux", LOCAL, true, LOCAL, ["--network", "host"]],
    ["a local external server on darwin", OWN, "darwin", LOCAL, true, INTERNAL, gateway],
    ["a remote external server", null, "linux", "https://sonar.example.com", true, "https://sonar.example.com", []],
  ])("reaches %s", async (_, own, platform, host, external, scannerUrl, network) => {
    os.platform.mockReturnValue(platform);
    kjContainerUrl.mockResolvedValue(own);
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    await runSonarScan({ sonarqube: { ...baseConfig.sonarqube, host, external } }, "my-key");
    const [, args, opts] = runCommand.mock.calls[0];
    expect(opts.env.SONAR_HOST_URL).toBe(scannerUrl);
    expect(args.slice(4, args.indexOf("-e"))).toEqual(network);
  });

  const upload = { exitCode: 0, stdout: "api/ce/task?id=AZ2", stderr: "" };
  const task = (body) => ({ status: 200, body: JSON.stringify({ task: body }) });
  // Each scan uploads, then its task is polled once and found in the given state.
  const scans = (...states) => states.forEach((state) => { runCommand.mockResolvedValueOnce(upload); sonarGet.mockResolvedValueOnce(task(state)); });

  // KJC-BUG-0263: the upload returns before the server processes it.
  it("returns once the server has processed the analysis the scanner uploaded", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: "INFO More about the report processing at http://localhost:9000/api/ce/task?id=AZ-task_1", stderr: "" });
    sonarGet.mockResolvedValueOnce(task({ status: "IN_PROGRESS" })).mockResolvedValueOnce(task({ status: "SUCCESS" }));
    const result = await runSonarScan(baseConfig, "my-key");
    expect(result.ok).toBe(true);
    expect([runCommand.mock.calls.length, sonarGet.mock.calls.length]).toEqual([1, 2]);
    expect(sonarGet.mock.calls[1].slice(0, 2)).toEqual([expect.stringContaining("/api/ce/task?id=AZ-task_1"), "token-123"]);
  });

  it("an analysis the server failed is a failed scan, said as such; no task in the log is said too", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const credentialUrl = ["https://u:pw", "db.local/x"].join("@");
    const errorMessage = `\u001b[31mbad ${credentialUrl} squ_abc123 ${"z".repeat(300)}\nsecond line`;
    scans({ status: "FAILED", errorMessage }, { status: "FAILED", errorMessage });
    const failed = await runSonarScan(baseConfig, "my-key");
    expect(failed.ok).toBe(false);
    expect(failed.stderr).toMatch(/did not finish analysis AZ2 \(FAILED\)/);
    expect(failed.stderr).toContain("open http://localhost:9000/project/background_tasks?id=my-key");
    expect(failed.stderr).not.toMatch(/pw@|squ_|second line|\u001b|z{201}/);
    expect([runCommand.mock.calls.length, sonarGet.mock.calls.length]).toEqual([2, 2]);
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: "ok", stderr: "" });
    const blind = await runSonarScan(baseConfig, "my-key");
    expect(blind.ok).toBe(false);
    expect(blind.note).toMatch(/names no analysis task/);
  });

  it("links the background tasks under the server's context path", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    scans({ status: "FAILED" }, { status: "FAILED" });
    const config = { ...baseConfig, sonarqube: { ...baseConfig.sonarqube, host: "https://example.com/sonar/", external: true } };
    expect((await runSonarScan(config, "my-key")).stderr).toContain("open https://example.com/sonar/project/background_tasks?id=my-key");
  });

  it("runs the scan once more after a canceled analysis, with the same options", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    scans({ status: "CANCELED" }, { status: "SUCCESS" });
    expect((await runSonarScan(baseConfig, "my-key")).ok).toBe(true);
    expect(runCommand.mock.calls[1]).toEqual(runCommand.mock.calls[0]);
  });

  it.each([["this scan", 5000, true], ["an earlier scan", -5000, false]])("reads the task from the report-task.txt of %s", async (_name, age, ok) => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    const dir = mkdtempSync(join(tmpdir(), "kj-sonar-report-"));
    try {
      mkdirSync(join(dir, "src"));
      mkdirSync(join(dir, ".scannerwork"));
      runCommand.mockImplementation(async () => {
        const report = join(dir, ".scannerwork", "report-task.txt");
        writeFileSync(report, "projectKey=my-key\nceTaskId=DONE\n");
        utimesSync(report, new Date(Date.now() + age), new Date(Date.now() + age));
        return { exitCode: 0, stdout: "ok", stderr: "" };
      });
      expect((await runSonarScan(baseConfig, "my-key", { cwd: dir })).ok).toBe(ok);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("derives project key from git remote.origin.url when not provided explicitly", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: "git@github.com:Acme/MyRepo.git\n",
        stderr: ""
      })
      .mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(baseConfig);

    expect(runCommand.mock.calls[0]).toEqual(["git", ["config", "--get", "remote.origin.url"]]);
    expect(runCommand.mock.calls[1][0]).toBe("docker");
    const opts = runCommand.mock.calls[1][2];
    expect(opts.env.SONAR_SCANNER_OPTS).toMatch(/-Dsonar\.projectKey=kj-myrepo-[a-f0-9]{12}/);
    expect(result.projectKey).toMatch(/^kj-myrepo-[a-f0-9]{12}$/);
    expect(result.ok).toBe(true);
  });

  // KJC-TSK-0838 step 3 — monorepo: a package is scanned from its own directory
  // under the key its properties declare, so the proof of coverage is about it.
  it("scans a nested package from its own directory with the key its properties declare", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    const dir = mkdtempSync(join(tmpdir(), "kj-sonar-pkg-"));
    try {
      writeFileSync(join(dir, "sonar-project.properties"), "sonar.projectKey=pkg-key\nsonar.sources=app\n");
      const result = await runSonarScan(baseConfig, null, { cwd: dir });
      const call = runCommand.mock.calls.find((c) => c[0] !== "git");
      expect(result.projectKey).toBe("pkg-key");
      expect(call[2].env.SONAR_SCANNER_OPTS).toContain("-Dsonar.projectKey=pkg-key");
      if (call[0] === "docker") expect(call[1]).toContain(`${dir}:/usr/src`);
      else expect(call[2].cwd).toBe(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // HU-5163: sonar.sources grows with the extra files; nothing declared is dropped or written.
  it.each([
    ["the repo's properties", "sonar.projectKey=k\nsonar.sources=app, \\\n  web\n", "app,web,vitest.config.js"],
    ["kj's own layout", null, "src,vitest.config.js"],
    ["properties without sonar.sources (the whole dir already)", "sonar.projectKey=k\n", null],
  ])("adds extra sources to %s", async (_name, props, expected) => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: "ok", stderr: "" });
    await inRepoWithoutProperties(async () => {
      if (props) writeFileSync("sonar-project.properties", props);
      writeFileSync("vitest.config.js", "x\n");
      const extraSources = ["vitest.config.js", "x -Dsonar.host.url=y", "../out.js"];
      await runSonarScan({ sonarqube: { ...baseConfig.sonarqube, scanner: {} } }, "k", { extraSources });
      const opts = runCommand.mock.calls.at(-1)[2].env.SONAR_SCANNER_OPTS;
      expect(/-Dsonar\.sources=(\S+)/.exec(opts)?.[1] ?? null).toBe(expected);
      expect(opts).not.toContain("host.url");
      expect(existsSync("sonar-project.properties")).toBe(Boolean(props));
    }, { withSrc: true });
  });

  // HU-5158: no src/, lib/ or app/: the code is analysed where it is, never refused.
  it("a project with no src, lib or app scans exactly the extra files, keeps its tests and says so once", async () => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    await inRepoWithoutProperties(async () => {
      for (const d of ["routes", "tests", "node_modules"]) mkdirSync(d);
      for (const f of ["routes/web.php", "node_modules/x.js", "tests/web.php"]) writeFileSync(f, "x\n");
      const config = { sonarqube: { ...baseConfig.sonarqube, scanner: { sources: "src,public,lib", exclusions: "**/node_modules/**" } } };
      const result = await runSonarScan(config, "k", { extraSources: ["routes/web.php", "node_modules/x.js", "tests/web.php"] });
      const opts = runCommand.mock.calls.at(-1)[2].env.SONAR_SCANNER_OPTS;
      expect(opts).toMatch(/-Dsonar\.sources=routes\/web\.php(\s|$)/);
      expect(opts).toContain("-Dsonar.tests=tests");
      expect(result.ok).toBe(true);
      expect(result.note).toBe("sonar: no sonar-project.properties and no src/, lib/, app/ folder, kj scanned with sonar.sources=routes/web.php, sonar.tests=tests: commit a sonar-project.properties to own the layout");
      expect(existsSync("sonar-project.properties")).toBe(false);
    });
  });

  it.each([
    ["plus the extra files", ["tools/x.js"], "backend,tools/x.js"],
    ["alone when the diff is inside them", ["backend/a.js"], "backend"],
    ["alone without extra files", [], "backend"],
  ])("with no src, lib or app, the configured sources on disk are scanned %s", async (_name, extraSources, expected) => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    await inRepoWithoutProperties(async () => {
      for (const f of ["backend/a.js", "tools/x.js"]) {
        mkdirSync(dirname(f));
        writeFileSync(f, "x\n");
      }
      const config = { sonarqube: { ...baseConfig.sonarqube, scanner: { sources: "backend,missing" } } };
      const result = await runSonarScan(config, "k", { extraSources });
      const opts = runCommand.mock.calls.at(-1)[2].env.SONAR_SCANNER_OPTS;
      expect(/-Dsonar\.sources=(\S+)/.exec(opts)?.[1]).toBe(expected);
      expect(result.ok).toBe(true);
      expect(result.note).toContain(`kj scanned with sonar.sources=${expected}:`);
      expect(await bareProjectSources(config, process.cwd(), extraSources)).toEqual([]);
    });
  });

  it("fails immediately when SonarQube service cannot be started", async () => {
    sonarUp.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "docker unavailable" });

    const result = await runSonarScan(baseConfig, "my-key");

    expect(runCommand).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("docker unavailable");
  });

  it("fails with actionable message when remote.origin.url is missing and no explicit key is provided", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        project_key: null,
        scanner: { sources: "src" }
      }
    };
    runCommand.mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "" });

    const result = await runSonarScan(config);

    expect(result.ok).toBe(false);
    expect(result.stderr).toBe(
      "Missing git remote.origin.url. Configure remote origin or set sonarqube.project_key explicitly."
    );
    expect(sonarUp).not.toHaveBeenCalled();
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand.mock.calls[0]).toEqual(["git", ["config", "--get", "remote.origin.url"]]);
    expect(runCommand.mock.calls[1].slice(0, 2)).toEqual(["git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]]);
  });

  it("resolves token from sonar-credentials.json when no token is configured", async () => {
    loadSonarCredentials.mockResolvedValue({ user: "admin", password: "secret123" });
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: null,
        admin_user: null,
        admin_password: null,
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    answers({ valid: true }, created("from-creds-file"));
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(true);
    expect(loginOf(fetchMock.mock.calls[0])).toBe("admin:secret123");
    const opts = runCommand.mock.calls[0][2];
    expect(opts.env.SONAR_TOKEN).toBe("from-creds-file");
    expect(process.env.KJ_SONAR_TOKEN).toBe("from-creds-file");
  });

  it("fails with actionable message when no token or credentials are available", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: null,
        admin_user: null,
        admin_password: null,
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("Unable to resolve Sonar token");
    expect(result.stderr).toContain("did not answer the login check. Fix: run 'kj sonar start'");
  });

  it("tries configured admin password before credentials file", async () => {
    loadSonarCredentials.mockResolvedValue({ user: "admin", password: "filepass" });
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: null,
        admin_user: "admin",
        admin_password: "configpass",
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    answers({ valid: false }, { valid: true }, created("from-file"));
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls.slice(0, 2).map(loginOf)).toEqual(["admin:configpass", "admin:filepass"]);
    const scanOpts = runCommand.mock.calls[0][2];
    expect(scanOpts.env.SONAR_TOKEN).toBe("from-file");
  });

  // HU-5157: the scanner's 401 is the evidence, whatever the login check said; the scan runs ONCE more.
  it.each([
    ["renews the token on a 401 after a valid login check", { valid: true }, "failed with HTTP 401 Unauthorized", false],
    ["renews the token on a 401 after an inconclusive login check", "<html>", "Not authorized. Check the property sonar.token", false],
    ["is not retried on another failure", { valid: true }, "parse error at line 401", false],
    ["is not retried on a 401 of an external server", { valid: true }, "HTTP 401", true],
  ])("a failed scan %s", async (does, loginCheck, stdout, external) => {
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    answers(loginCheck, { valid: true }, created("renewed"));
    runCommand.mockResolvedValue({ exitCode: 1, stdout, stderr: "" });
    expect((await runSonarScan({ sonarqube: { ...baseConfig.sonarqube, external } }, "my-key")).ok).toBe(false);
    const renews = does.startsWith("renews");
    expect(runCommand.mock.calls.map((c) => c[2].env.SONAR_TOKEN)).toEqual(renews ? ["token-123", "renewed"] : ["token-123"]);
    expect(fetchMock.mock.calls.map(loginOf)).toEqual(["token-123:", ...(renews ? [expect.stringMatching(/^admin:/), expect.stringMatching(/^admin:/)] : [])]);
  });

  // KJC-BUG-0280 (#1979): a docs-only repo has nothing to analyse; the scan is
  // skipped with one line BEFORE SonarQube is started, and nothing is written.
  it("skips the scan with one line when the repo has no folder to analyse", async () => {
    await inRepoWithoutProperties(async () => {
      const result = await runSonarScan(baseConfig, "my-key");
      expect(result).toMatchObject({ ok: false, skipped: true });
      expect(result.stderr).toMatch(/^sonar: no src\/.*folder to analyse/);
      expect(result.stderr).not.toContain("\n");
      expect(sonarUp).not.toHaveBeenCalled();
      expect(runCommand).not.toHaveBeenCalled();
    });
  });

  it("filters non-existing scanner source folders to avoid Sonar scan failure", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        scanner: { sources: "src,public,lib" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });

    await inRepoWithoutProperties(async () => {
      const result = await runSonarScan(config, "my-key");
      expect(result.ok).toBe(true);
      const scannerEnv = runCommand.mock.calls[0][2].env.SONAR_SCANNER_OPTS;
      expect(scannerEnv).toContain("-Dsonar.sources=src");
      expect(scannerEnv).not.toContain("public");
      expect(scannerEnv).not.toContain("lib");
      expect(scannerEnv).not.toContain("sonar.javascript.lcov.reportPaths");
    }, { withSrc: true });
  });

  // KJC-BUG-0445: the folders are checked in the SCANNED directory, not in process.cwd().
  it("filters the source folders against the scanned directory, not the process cwd", async () => {
    const config = { sonarqube: { host: "http://localhost:9000", token: "token-123", scanner: { sources: "src,public,lib" } } };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    const scanned = mkdtempSync(join(tmpdir(), "kj-sonar-scanned-"));
    try {
      mkdirSync(join(scanned, "lib"));
      await inRepoWithoutProperties(async () => {
        await runSonarScan(config, "my-key", { cwd: scanned });
        const opts = runCommand.mock.calls[0][2].env.SONAR_SCANNER_OPTS;
        expect(opts).toContain("-Dsonar.sources=lib");
        expect(opts).not.toMatch(/sonar\.sources=[^ ]*src/);
      }, { withSrc: true });
    } finally { rmSync(scanned, { recursive: true, force: true }); }
  });

  it("runs configured coverage command and injects lcov path only when configured and existing", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        coverage: {
          enabled: true,
          command: "echo coverage",
          timeout_ms: 12345,
          block_on_failure: true,
          lcov_report_path: "package.json"
        },
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand
      .mockResolvedValueOnce({ exitCode: 0, stdout: "coverage ok", stderr: "" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    await inRepoWithoutProperties(async () => {
      const result = await runSonarScan(config, "my-key");
      expect(result.ok).toBe(true);
      expect(runCommand.mock.calls[0][0]).toBe("bash");
      expect(runCommand.mock.calls[0][1]).toEqual(["-c", "echo coverage"]);
      expect(runCommand.mock.calls[0][2]).toEqual({ timeout: 12345 });
      expect(runCommand.mock.calls[1][0]).toBe("docker");
      const scannerEnv = runCommand.mock.calls[1][2].env.SONAR_SCANNER_OPTS;
      expect(scannerEnv).toContain("-Dsonar.javascript.lcov.reportPaths=package.json");
    }, { withSrc: true });
  });

  it("fails when coverage command fails and block_on_failure is true", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        coverage: {
          enabled: true,
          command: "exit 1",
          block_on_failure: true
        },
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 1, stdout: "", stderr: "coverage failed" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("coverage failed");
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand.mock.calls[0][0]).toBe("bash");
  });

  it("continues when coverage command fails and block_on_failure is false", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        coverage: {
          enabled: true,
          command: "exit 1",
          block_on_failure: false
        },
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "coverage failed" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(true);
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(runCommand.mock.calls[0][0]).toBe("bash");
    expect(runCommand.mock.calls[1][0]).toBe("docker");
  });

  it("supports lcov-only mode without coverage command when report exists", async () => {
    const config = {
      sonarqube: {
        host: "http://localhost:9000",
        token: "token-123",
        coverage: {
          enabled: true,
          command: null,
          lcov_report_path: "package.json",
          block_on_failure: true
        },
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValueOnce({ exitCode: 0, stdout: SCANNED, stderr: "" });

    await inRepoWithoutProperties(async () => {
      const result = await runSonarScan(config, "my-key");
      expect(result.ok).toBe(true);
      expect(runCommand).toHaveBeenCalledTimes(1);
      expect(runCommand.mock.calls[0][0]).toBe("docker");
      const scannerEnv = runCommand.mock.calls[0][2].env.SONAR_SCANNER_OPTS;
      expect(scannerEnv).toContain("-Dsonar.javascript.lcov.reportPaths=package.json");
    }, { withSrc: true });
  });

  it("injects jacoco paths with lcov; a missing jacoco path blocks or is dropped (HU-4073)", async () => {
    const cov = (extra) => ({ sonarqube: { host: "http://localhost:9000", token: "t", scanner: { sources: "src" },
      coverage: { enabled: true, command: null, lcov_report_path: "package.json", ...extra } } });
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });
    await inRepoWithoutProperties(async () => {
      const ok = await runSonarScan(cov({ jacoco_xml_report_paths: "package.json" }), "k");
      expect(ok.ok).toBe(true);
      const opts = runCommand.mock.calls[0][2].env.SONAR_SCANNER_OPTS;
      expect(opts).toContain("-Dsonar.coverage.jacoco.xmlReportPaths=package.json");
      expect(opts).toContain("-Dsonar.javascript.lcov.reportPaths=package.json");
      runCommand.mockClear();
      const blocked = await runSonarScan(cov({ jacoco_xml_report_paths: "package.json,nope.xml", block_on_failure: true }), "k");
      expect(blocked.ok).toBe(false);
      expect(blocked.stderr).toContain("nope.xml");
      const soft = await runSonarScan(cov({ jacoco_xml_report_paths: "nope.xml", block_on_failure: false }), "k");
      expect(soft.ok).toBe(true);
      expect(runCommand.mock.calls[0][2].env.SONAR_SCANNER_OPTS).not.toContain("jacoco");
    }, { withSrc: true });
  });

  it("uses configured Sonar network and scanner timeout", async () => {
    const config = {
      sonarqube: {
        host: "http://sonar.internal:9000",
        token: "token-123",
        network: "custom_sonar_net",
        timeouts: {
          scanner_ms: 123456
        },
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(true);
    expect(runCommand.mock.calls[0][1]).toContain("--network");
    expect(runCommand.mock.calls[0][1]).toContain("custom_sonar_net");
    expect(runCommand.mock.calls[0][2].timeout).toBe(123456);
  });

  it("does not force custom docker network when sonarqube.external=true", async () => {
    const config = {
      sonarqube: {
        host: "http://sonar.external:9000",
        token: "token-123",
        external: true,
        network: "custom_sonar_net",
        scanner: { sources: "src" }
      }
    };
    sonarUp.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    runCommand.mockResolvedValue({ exitCode: 0, stdout: SCANNED, stderr: "" });

    const result = await runSonarScan(config, "my-key");

    expect(result.ok).toBe(true);
    expect(runCommand.mock.calls[0][1]).not.toContain("--network");
    expect(runCommand.mock.calls[0][1]).not.toContain("custom_sonar_net");
  });
});
