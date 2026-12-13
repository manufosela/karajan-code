import { describe, expect, it, vi, beforeEach } from "vitest";

// HU-5657: the requests go in-process; here the server answers whatever sonarGet is given.
vi.mock("../../src/sonar/http.js", () => ({
  sonarGet: vi.fn()
}));

vi.mock("../../src/sonar/project-key.js", () => ({
  resolveSonarqubeProjectKey: vi.fn().mockResolvedValue("my-project")
}));

vi.mock("../../src/sonar/token-recovery.js", () => ({ recoverSonarToken: vi.fn() }));

vi.stubGlobal("fetch", async () => { throw new Error("no network in tests"); });

describe("[opt-in: sonar] sonar/api", () => {
  let getQualityGateStatus, getOpenIssues, sonarGet, recover;

  const baseConfig = {
    sonarqube: {
      host: "http://localhost:9000",
      token: "test-token",
      max_scan_retries: 1
    }
  };
  // What the server answers, and a request that never reaches it.
  const http = (status, body = "") => ({ status, body });
  const [down, timedOut] = [new TypeError("fetch failed"), new DOMException("The operation was aborted due to timeout", "TimeoutError")];

  beforeEach(async () => {
    vi.resetAllMocks();
    sonarGet = (await import("../../src/sonar/http.js")).sonarGet;
    recover = (await import("../../src/sonar/token-recovery.js")).recoverSonarToken;
    recover.mockResolvedValue({ ok: false, reason: "no token" });
    const { resolveSonarqubeProjectKey } = await import("../../src/sonar/project-key.js");
    resolveSonarqubeProjectKey.mockResolvedValue("my-project");
    const api = await import("../../src/sonar/api.js");
    getQualityGateStatus = api.getQualityGateStatus;
    getOpenIssues = api.getOpenIssues;
  });

  describe("getQualityGateStatus", () => {
    it("returns gate status for successful response", async () => {
      sonarGet.mockResolvedValue(http(200, JSON.stringify({ projectStatus: { status: "OK" } })));

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(true);
      expect(result.status).toBe("OK");
    });

    it("returns ERROR status when gate fails", async () => {
      sonarGet.mockResolvedValue(http(200, JSON.stringify({ projectStatus: { status: "ERROR" } })));

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(true);
      expect(result.status).toBe("ERROR");
    });

    it("throws SonarApiError on connection failure (no answer)", async () => {
      sonarGet.mockRejectedValue(down);

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/not reachable/i);
    });

    it("throws SonarApiError with 401 hint on auth failure", async () => {
      sonarGet.mockResolvedValue(http(401, "Unauthorized"));

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/401/);
      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/token|auth/i);
    });

    it("throws SonarApiError on non-200 HTTP status", async () => {
      sonarGet.mockResolvedValue(http(404, "Not Found"));

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/404/);
    });

    it("throws on unparseable JSON body with 200 status", async () => {
      sonarGet.mockResolvedValue(http(200, "this is not json"));

      const result = await getQualityGateStatus(baseConfig);
      expect(result.ok).toBe(false);
      expect(result.status).toBe("ERROR");
    });

    it("includes URL in error for connection failures", async () => {
      sonarGet.mockRejectedValue(down);

      await expect(getQualityGateStatus(baseConfig)).rejects.toThrow(/localhost:9000/);
    });
  });

  describe("getOpenIssues", () => {
    it("returns issues for successful response", async () => {
      // KJC-BUG-0339: real issues name their project; one that cannot is not kept.
      sonarGet.mockResolvedValue(http(200, JSON.stringify({ total: 2, issues: [{ key: "i1", project: "my-project" }, { key: "i2", component: "my-project:src/a.js" }] })));

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(2);
      expect(result.issues).toHaveLength(2);
    });

    it("returns empty issues for successful response with no issues", async () => {
      sonarGet.mockResolvedValue(http(200, JSON.stringify({ total: 0, issues: [] })));

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(0);
      expect(result.issues).toEqual([]);
    });

    it("throws SonarApiError on connection failure", async () => {
      sonarGet.mockRejectedValue(down);

      await expect(getOpenIssues(baseConfig)).rejects.toThrow(/not reachable/i);
    });

    it("throws SonarApiError on 401", async () => {
      sonarGet.mockResolvedValue(http(401, "Unauthorized"));

      await expect(getOpenIssues(baseConfig)).rejects.toThrow(/401/);
    });

    it("returns empty on unparseable JSON body with 200", async () => {
      sonarGet.mockResolvedValue(http(200, "not json"));

      const result = await getOpenIssues(baseConfig);
      expect(result.total).toBe(0);
      expect(result.issues).toEqual([]);
    });

    it("passes custom projectKey when provided", async () => {
      const { resolveSonarqubeProjectKey } = await import("../../src/sonar/project-key.js");
      sonarGet.mockResolvedValue(http(200, JSON.stringify({ total: 0, issues: [] })));

      await getOpenIssues(baseConfig, "custom-key");
      // KJC-BUG-0226: la consulta dice ademas QUE directorio le importa, para
      // resolver la misma clave con la que el scanner subio el analisis.
      expect(resolveSonarqubeProjectKey).toHaveBeenCalledWith(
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
      sonarGet
        .mockResolvedValueOnce(http(200, '{"task":{"status":"PENDING"}}'))
        .mockResolvedValueOnce(http(200, '{"task":{"status":"SUCCESS"}}'));
      expect(await waitForAnalysis(baseConfig, "T1", { sleep })).toEqual({ ok: true, status: "SUCCESS" });
      expect(sleep).toHaveBeenCalledTimes(1);
      sonarGet.mockResolvedValue(http(200, '{"task":{"status":"IN_PROGRESS"}}'));
      expect(await waitForAnalysis(baseConfig, "T2", { timeoutMs: 0, sleep })).toMatchObject({ ok: false, timedOut: true });
    });

    // HU-5159: the fake clock advances 60s per sleep; a queue body of null is a 403.
    const server = (taskStatus, queueBody) => {
      let t = 0;
      let polls = 0;
      sonarGet.mockImplementation(async (url) => {
        const body = url.includes("/api/ce/task?")
          ? { task: { status: taskStatus(++polls), componentKey: "k", ...(taskStatus(polls) === "FAILED" ? { errorMessage: "boom" } : {}) } }
          : queueBody(url, polls);
        return body ? http(200, JSON.stringify(body)) : http(403);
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

    it.each([
      ["fails", down],
      ["times out", timedOut],
    ])("limits every request, and a diagnostic that %s gives no queue", async (_name, expired) => {
      const clock = server(() => "PENDING", () => null);
      const answer = sonarGet.getMockImplementation();
      sonarGet.mockImplementation(async (url, ...rest) => (url.includes("/api/ce/task?") ? answer(url, ...rest) : Promise.reject(expired)));
      expect(await wait(clock, { sonarqube: { ...baseConfig.sonarqube, timeouts: { analysis_ms: 70_000 } } }))
        .toEqual({ ok: false, status: "PENDING", timedOut: true, queue: null });
      const limits = sonarGet.mock.calls.map(([, , timeoutMs]) => timeoutMs);
      expect(limits).toEqual([30_000, 10_000, 5000, 5000]); // polls: the 30s cap, then what is left
    });

    it("reports a poll cut by the deadline as timed out", async () => {
      const clock = server(() => "PENDING", () => null);
      sonarGet.mockImplementation(async () => { await clock.sleep(); throw timedOut; });
      expect(await wait({ ...clock, timeoutMs: 1000 })).toMatchObject({ ok: false, timedOut: true, queue: null });
    });

    const success = http(200, '{"task":{"status":"SUCCESS"}}');
    // One answer per request, in order: an Error is a request that never reached the server.
    const replies = (...answers) => answers.forEach((a) => (a instanceof Error ? sonarGet.mockRejectedValueOnce(a) : sonarGet.mockResolvedValueOnce(a)));
    const retrying = { sonarqube: { ...baseConfig.sonarqube, max_scan_retries: 3 } };

    it.each([down, http(501), http(429)])("takes a transient failure as no answer yet: the next poll is the retry (%o)", async (failure) => {
      const clock = { now: () => 0, sleep: vi.fn(), log: vi.fn() };
      replies(failure, failure, success);
      expect(await wait(clock, retrying)).toEqual({ ok: true, status: "SUCCESS" });
      expect([sonarGet.mock.calls.length, clock.sleep.mock.calls.length]).toEqual([3, 2]);
    });

    it("times out at the bound on a server that stays unreachable, with no backoff of its own", async () => {
      const clock = server(() => "PENDING", () => null);
      sonarGet.mockRejectedValue(down);
      expect(await wait(clock, retrying)).toMatchObject({ ok: false, timedOut: true, queue: null });
      expect([clock.now(), sonarGet.mock.calls.length]).toEqual([600_000, 12]); // 10 polls, 2 diagnostics
    });

    it("throws a permanent error of a poll at once", async () => {
      sonarGet.mockResolvedValue(http(404));
      await expect(wait({})).rejects.toThrow(/404/);
      expect(sonarGet).toHaveBeenCalledTimes(1);
    });

    it("recovers the token on a later poll, after a transient first read, then succeeds", async () => {
      const clock = server(() => "PENDING", () => null);
      recover.mockImplementation(async () => { await clock.sleep(); return { ok: true }; });
      replies(down, http(401), success);
      expect(await wait({ ...clock, timeoutMs: 70_000 })).toEqual({ ok: true, status: "SUCCESS" });
      // The request after the recovery is bounded like a poll: what was left, not eaten by the recovery.
      expect(sonarGet.mock.calls.map(([, , timeoutMs]) => timeoutMs)).toEqual([30_000, 10_000, 10_000]);
    });

    it("throws a second 401 with its message, and never starts a second recovery", async () => {
      recover.mockResolvedValue({ ok: true });
      sonarGet.mockResolvedValue(http(401));
      await expect(wait({})).rejects.toThrow(/even after auto-recovery/);
      expect([sonarGet.mock.calls.length, recover.mock.calls.length]).toEqual([2, 1]);
    });

    it("does not let a recovery eat the bound, and the rest never exceeds it", async () => {
      const clock = server(() => "PENDING", () => null);
      const answer = sonarGet.getMockImplementation();
      recover.mockImplementation(async () => { await clock.sleep(); return { ok: true }; });
      sonarGet.mockImplementation(answer).mockResolvedValueOnce(http(401));
      expect(await wait({ ...clock, timeoutMs: 180_000 })).toMatchObject({ ok: false, timedOut: true });
      expect(clock.now()).toBe(240_000); // 60s of recovery, then exactly the bound
    });

    it("leaves other requests without a time limit", async () => {
      sonarGet.mockResolvedValue(http(200, "{}"));
      await getQualityGateStatus(baseConfig);
      expect(sonarGet.mock.calls[0][2]).toBe(0); // 0 = no time limit
    });

    it("hands over the server's error of a failed analysis", async () => {
      expect(await wait(server(() => "FAILED", () => null))).toEqual({ ok: false, status: "FAILED", errorMessage: "boom" });
    });
  });
});
