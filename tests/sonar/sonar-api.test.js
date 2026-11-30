import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../src/utils/process.js", () => ({
  runCommand: vi.fn()
}));

vi.mock("../../src/sonar/project-key.js", () => ({
  resolveSonarProjectKey: vi.fn().mockResolvedValue("my-project")
}));

vi.stubGlobal("fetch", async () => { throw new Error("no network in tests"); });

describe("[opt-in: sonar] sonar/api", () => {
  let getQualityGateStatus, getOpenIssues, runCommand;

  const baseConfig = {
    sonarqube: {
      host: "http://localhost:9000",
      token: "test-token",
      max_scan_retries: 1
    }
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    const processMod = await import("../../src/utils/process.js");
    runCommand = processMod.runCommand;
    const { resolveSonarProjectKey } = await import("../../src/sonar/project-key.js");
    resolveSonarProjectKey.mockResolvedValue("my-project");
    const api = await import("../../src/sonar/api.js");
    getQualityGateStatus = api.getQualityGateStatus;
    getOpenIssues = api.getOpenIssues;
  });

  describe("getQualityGateStatus", () => {
    it("returns gate status for successful response", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: JSON.stringify({ projectStatus: { status: "OK" } }) + "\n200",
        stderr: ""
      });

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(true);
      expect(result.status).toBe("OK");
    });

    it("returns ERROR status when gate fails", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: JSON.stringify({ projectStatus: { status: "ERROR" } }) + "\n200",
        stderr: ""
      });

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(true);
      expect(result.status).toBe("ERROR");
    });

    it("throws SonarApiError on connection failure (curl exit != 0)", async () => {
      runCommand.mockResolvedValue({
        exitCode: 7,
        stdout: "",
        stderr: "Failed to connect to localhost port 9000"
      });

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/not reachable/i);
    });

    it("throws SonarApiError with 401 hint on auth failure", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: "Unauthorized\n401",
        stderr: ""
      });

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/401/);
      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/token|auth/i);
    });

    it("throws SonarApiError on non-200 HTTP status", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: "Not Found\n404",
        stderr: ""
      });

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/404/);
    });

    it("throws on unparseable JSON body with 200 status", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: "this is not json\n200",
        stderr: ""
      });

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(false);
      expect(result.status).toBe("ERROR");
    });

    it("includes URL in error for connection failures", async () => {
      runCommand.mockResolvedValue({
        exitCode: 7,
        stdout: "",
        stderr: "Connection refused"
      });

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/localhost:9000/);
    });
  });

  describe("getOpenIssues", () => {
    it("returns issues for successful response", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        // KJC-BUG-0339: real issues name their project; one that cannot is not kept.
        stdout: JSON.stringify({ total: 2, issues: [{ key: "i1", project: "my-project" }, { key: "i2", component: "my-project:src/a.js" }] }) + "\n200",
        stderr: ""
      });

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(2);
      expect(result.issues).toHaveLength(2);
    });

    it("returns empty issues for successful response with no issues", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: JSON.stringify({ total: 0, issues: [] }) + "\n200",
        stderr: ""
      });

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(0);
      expect(result.issues).toEqual([]);
    });

    it("throws SonarApiError on connection failure", async () => {
      runCommand.mockResolvedValue({
        exitCode: 7,
        stdout: "",
        stderr: "Connection refused"
      });

      await expect(getOpenIssues(baseConfig)).rejects.toThrow(/not reachable/i);
    });

    it("throws SonarApiError on 401", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: "Unauthorized\n401",
        stderr: ""
      });

      await expect(getOpenIssues(baseConfig)).rejects.toThrow(/401/);
    });

    it("returns empty on unparseable JSON body with 200", async () => {
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: "not json\n200",
        stderr: ""
      });

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(0);
      expect(result.issues).toEqual([]);
    });

    it("passes custom projectKey when provided", async () => {
      const { resolveSonarProjectKey } = await import("../../src/sonar/project-key.js");
      runCommand.mockResolvedValue({
        exitCode: 0,
        stdout: JSON.stringify({ total: 0, issues: [] }) + "\n200",
        stderr: ""
      });

      await getOpenIssues(baseConfig, "custom-key");
      // KJC-BUG-0226: la consulta dice ademas QUE directorio le importa, para
      // resolver la misma clave con la que el scanner subio el analisis.
      expect(resolveSonarProjectKey).toHaveBeenCalledWith(
        baseConfig,
        expect.objectContaining({ projectKey: "custom-key", cwd: expect.any(String) }),
      );
    });
  });

  // KJC-BUG-0263
  describe("waitForAnalysis", () => {
    it("polls until a final status, and gives up when the time runs out", async () => {
      const { waitForAnalysis } = await import("../../src/sonar/api.js");
      const sleep = vi.fn().mockResolvedValue();
      runCommand
        .mockResolvedValueOnce({ exitCode: 0, stdout: '{"task":{"status":"PENDING"}}\n200', stderr: "" })
        .mockResolvedValueOnce({ exitCode: 0, stdout: '{"task":{"status":"SUCCESS"}}\n200', stderr: "" });
      expect(await waitForAnalysis(baseConfig, "T1", { sleep })).toEqual({ ok: true, status: "SUCCESS" });
      expect(sleep).toHaveBeenCalledTimes(1);
      runCommand.mockResolvedValue({ exitCode: 0, stdout: '{"task":{"status":"IN_PROGRESS"}}\n200', stderr: "" });
      expect(await waitForAnalysis(baseConfig, "T2", { timeoutMs: 0, sleep })).toMatchObject({ ok: false, timedOut: true });
    });

    // HU-5159: the fake clock advances 60s per sleep; a queue body of null is a 403.
    const server = (taskStatus, queueBody) => {
      let t = 0;
      let polls = 0;
      runCommand.mockImplementation(async (_cmd, args) => {
        const url = args.at(-1);
        const body = url.includes("/api/ce/task?")
          ? { task: { status: taskStatus(++polls), componentKey: "k", ...(taskStatus(polls) === "FAILED" ? { errorMessage: "boom" } : {}) } }
          : queueBody(url, polls);
        return { exitCode: 0, stdout: body ? `${JSON.stringify(body)}\n200` : "\n403", stderr: "" };
      });
      return { now: () => t, sleep: async () => { t += 60_000; }, log: vi.fn() };
    };
    const wait = async (clock, config = baseConfig) => (await import("../../src/sonar/api.js")).waitForAnalysis(config, "T", clock);
    const until = (status) => (polls) => (polls < 8 ? status : "SUCCESS");

    it.each([
      ["a queue that moves", "PENDING", (_url, polls) => ({ pending: 20 - polls, inProgress: 1 })],
      ["a queue nobody may read", "PENDING", () => null],
      ["an analysis in progress", "IN_PROGRESS", () => null],
    ])("keeps waiting for %s, and says so once", async (_name, status, queue) => {
      const clock = server(until(status), queue);
      expect(await wait(clock)).toEqual({ ok: true, status: "SUCCESS" });
      expect(clock.log).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["the activity status", (url) => (url.includes("activity_status") ? { pending: 3, inProgress: 1 } : null), "3 pending, 1 in progress"],
      ["the project's queue", (url) => (url.includes("component=k") ? { queue: [{ id: "a" }, { id: "T" }] } : null), "position 2 of 2"],
    ])("waits the whole bound on a steady queue, then reports it as read from %s", async (_name, queue, seen) => {
      const clock = server(() => "PENDING", queue);
      expect(await wait(clock)).toEqual({ ok: false, status: "PENDING", timedOut: true, queue: seen });
      expect(clock.now()).toBe(600_000);
    });

    it.each([[undefined, 600_000], [180_000, 180_000]])("bounds the total wait (analysis_ms %s)", async (analysisMs, total) => {
      const clock = server(() => "IN_PROGRESS", () => null);
      const config = { sonarqube: { ...baseConfig.sonarqube, timeouts: { analysis_ms: analysisMs } } };
      expect(await wait(clock, config)).toMatchObject({ ok: false, timedOut: true });
      expect(clock.now()).toBe(total);
    });

    it("hands over the server's error of a failed analysis", async () => {
      expect(await wait(server(() => "FAILED", () => null))).toEqual({ ok: false, status: "FAILED", errorMessage: "boom" });
    });
  });
});
