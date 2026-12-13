// HU-5657: a Sonar token travels in the Authorization header of an in-process request, never in a
// process's arguments, where another local user could read it while the process starts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const { runCommand } = await import("../../src/utils/process.js");
const { sonarGet } = await import("../../src/sonar/http.js");
const { getOpenIssues } = await import("../../src/sonar/api.js");
const { checkSonarcloudToken } = await import("../../src/sonar/sonarcloud-scope.js");

const [SQ_TOKEN, CLOUD_TOKEN] = ["sq-token-hu5657", "cloud-token-hu5657"];
const BODY = '{"issues":[],"valid":true}';
const loginOf = ([, init]) => Buffer.from(init.headers.Authorization.replace(/^Basic /, ""), "base64").toString();
let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-sonar-http-"));
  for (const key of ["KJ_SONAR_TOKEN", "KJ_SONAR_PROJECT_KEY"]) vi.stubEnv(key, "");
  vi.stubEnv("KARAJAN_HOME", dir);
  vi.stubEnv("KJ_SONARCLOUD_TOKEN", CLOUD_TOKEN);
  runCommand.mockReset().mockResolvedValue({ exitCode: 0, stdout: "refs/heads/feat/x\n", stderr: "" });
  fetchMock.mockReset().mockResolvedValue({ status: 200, text: async () => BODY });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("a Sonar token never reaches a process's arguments (HU-5657)", () => {
  it("goes in the Authorization header, with a time limit only when one is asked", async () => {
    expect(await sonarGet("https://sonar.test/api/x", "t1", 10_000)).toEqual({ status: 200, body: BODY });
    await sonarGet("https://sonar.test/api/x", "t1");
    expect(fetchMock.mock.calls.map(loginOf)).toEqual(["t1:", "t1:"]);
    expect(fetchMock.mock.calls.map(([, init]) => init.signal instanceof AbortSignal)).toEqual([true, false]);
  });

  it.each([
    ["SonarQube", { sonarqube: { host: "http://sq.test", token: SQ_TOKEN, project_key: "k", max_scan_retries: 1 } }, "http://sq.test", SQ_TOKEN],
    ["SonarCloud", { sonarqube: { host: "http://sq.test", token: SQ_TOKEN, max_scan_retries: 1 }, sonarcloud: { enabled: true, organization: "Org", project_key: "Org_App" } }, "https://sonarcloud.io", CLOUD_TOKEN],
  ])("a %s read sends its own token to its own host, in-process", async (_name, config, host, token) => {
    await getOpenIssues({ projectDir: dir, ...config });
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).origin)).toEqual([host]);
    expect(fetchMock.mock.calls.map(loginOf)).toEqual([`${token}:`]);
    expect(JSON.stringify(runCommand.mock.calls)).not.toMatch(/token-hu5657/);
  });

  it("the SonarCloud ready probe sends its token the same way, within 10s", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await checkSonarcloudToken("https://sonarcloud.io", CLOUD_TOKEN)).toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["https://sonarcloud.io/api/authentication/validate"]);
    expect(fetchMock.mock.calls.map(loginOf)).toEqual([`${CLOUD_TOKEN}:`]);
    expect([runCommand.mock.calls.length, timeout.mock.calls.map(([ms]) => ms)]).toEqual([0, [10_000]]);
  });
});
