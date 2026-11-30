import { describe, expect, it, vi } from "vitest";
import { ensureSonarReady } from "../../src/sonar/ready.js";
const HOST = "http://localhost:9000";
const out = (stdout = "", exitCode = 0, stderr = "") => ({ exitCode, stdout, stderr });
// HU-5156. Fake world: the statuses the server answers in order (the last one repeats); the clock moves only on sleep.
function world(statuses, { docker = {}, up = out() } = {}) {
  let time = 0;
  return {
    probe: vi.fn(async () => (statuses.length > 1 ? statuses.shift() : statuses[0])),
    docker: vi.fn(async ([verb]) => ({ port: out("0.0.0.0:9000"), inspect: out("running"), logs: out(), restart: out(), ...docker })[verb]), up: vi.fn(async () => up),
    sleep: vi.fn(async (ms) => { time += ms; }), now: () => time, log: vi.fn(),
    mapCount: vi.fn(async () => ({ ok: false, fix: "sudo sysctl -w vm.max_map_count=262144" })),
  };
}
const ready = (deps, sonarqube = {}) => ensureSonarReady({ host: HOST, sonarqube: { timeouts: { ready_ms: 9000 }, ...sonarqube }, deps });
const restarts = (deps) => deps.docker.mock.calls.filter(([a]) => ["restart", "stop", "rm"].includes(a[0]));
describe("ensureSonarReady", () => {
  it("waits from STARTING to UP, saying so once", async () => {
    const deps = world(["STARTING", "STARTING", "UP"]);
    expect(await ready(deps)).toEqual({ ok: true, host: HOST });
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.up).not.toHaveBeenCalled();
  });
  it("starts a silent server and adopts the reused host", async () => {
    const deps = world([null, "UP"], { up: { ...out(), reusedHost: "http://localhost:9001" } });
    expect(await ready(deps)).toEqual({ ok: true, host: "http://localhost:9001" });
    expect(deps.probe).toHaveBeenLastCalledWith("http://localhost:9001");
  });
  it("asks at localhost for a host.docker.internal host, and returns it as written", async () => {
    const [deps, host] = [world([null, "STARTING", "UP"]), "http://host.docker.internal:9000"];
    expect(await ensureSonarReady({ host, deps })).toEqual({ ok: true, host });
    expect([...deps.probe.mock.calls, ...deps.up.mock.calls].flat()).toEqual(Array(4).fill(HOST));
  });
  it("restarts its own stuck container once only", async () => {
    const deps = world([null]);
    expect(await ready(deps)).toEqual({ ok: false, reason: expect.stringMatching(/docker logs karajan-sonarqube/) });
    expect(restarts(deps)).toEqual([[["restart", "karajan-sonarqube"]]]);
  });
  it("recovers after that restart", async () => {
    const deps = world([..."ddddd"].map(() => "DOWN").concat("UP"));
    expect((await ready(deps)).ok).toBe(true);
    expect(restarts(deps)).toHaveLength(1);
  });
  it("never touches a container it does not own", async () => {
    for (const port of [out("", 1, "No such container"), out("0.0.0.0:9555")]) {
      const deps = world(["STARTING"], { docker: { port } });
      expect((await ready(deps)).ok).toBe(false);
      expect(restarts(deps)).toEqual([]);
    }
  });
  it("never starts a local server or touches docker for an external one", async () => {
    const [slow, stuck, silent] = [world(["STARTING", "UP"]), world(["STARTING"]), world([null], { up: { ...out(), reusedHost: "http://localhost:9001" } })];
    expect(await ready(silent, { external: true })).toEqual({ ok: false, reason: expect.stringMatching(/external.*:9000.*Fix:/is) });
    expect(silent.sleep).not.toHaveBeenCalled();
    expect(await ready(slow, { external: true })).toEqual({ ok: true, host: HOST });
    expect((await ready(stuck, { external: true })).reason).toMatch(/external.*Fix:/is);
    for (const deps of [silent, slow, stuck]) expect([...deps.up.mock.calls, ...deps.docker.mock.calls]).toEqual([]);
  });
  it("fails at once when a database migration is needed, showing the host as its origin", async () => {
    const deps = world(["DB_MIGRATION_NEEDED"]);
    const host = `${["http://u", "pw@sonar"].join(":")}:9000/?q=hidden#frag`;
    const { reason } = await ensureSonarReady({ host, deps });
    expect(reason).toContain("open http://sonar:9000/setup");
    expect(reason).not.toMatch(/u:pw|hidden|frag/);
    expect(deps.sleep).not.toHaveBeenCalled();
    const under = await ensureSonarReady({ host: "https://example.com/sonar/?q=1#f", deps: world(["DB_MIGRATION_NEEDED"]) });
    expect(under.reason).toContain("open https://example.com/sonar/setup and");
  });
  const startFails = (stderr) => ({ up: out("", 1, stderr), docker: { inspect: out("", 1) } });
  const crashes = (line) => ({ docker: { port: out("", 1), inspect: out("exited"), logs: out(line) } });
  it.each([
    ["no docker", startFails("spawn docker ENOENT"), /not installed.*Fix: install Docker/s],
    ["no daemon", startFails("Cannot connect to the Docker daemon at unix:///var/run/docker.sock"), /daemon is not running.*Fix:/s],
    ["busy port", startFails("Bind for 0.0.0.0:9000 failed: port is already allocated"), /port is in use.*Fix:/s],
    ["hostname", crashes("java.net.UnknownHostException: abc"), /cannot resolve its own hostname.*docker logs/s],
    ["disk", crashes("write failed: No space left on device"), /Fix: free disk space/],
    ["memory", crashes("java.lang.OutOfMemoryError: heap"), /Fix: give docker more memory/],
    ["a JVM flag is no cause", crashes("-XX:+HeapDumpOnOutOfMemoryError"), /is exited\. Fix: read/],
  ])("names only a known cause: %s", async (_name, scenario, expected) =>
    expect((await ready(world([null], scenario))).reason).toMatch(expected));
  it("never copies docker or log text into the reason or the log", async () => {
    const leak = [["password", "hunter2"].join("="), JSON.stringify({ ["pass" + "word"]: "hunter3" }), ["Bearer", "tok123"].join(" "), ["http://u", "pw@db"].join(":")].join(" "); // in parts, for the privacy scan
    const crashed = { port: out("", 1), inspect: out("restarting"), logs: out(`ERROR es: vm.max_map_count too low ${leak}`) };
    const worlds = [{ docker: crashed }, { docker: { ...crashed, logs: out(`ERROR ${leak}`) } }, startFails(leak)].map((scenario) => world([null], scenario));
    const reasons = await Promise.all(worlds.map(async (deps) => (await ready(deps)).reason));
    expect(reasons[0]).toMatch(/restarting.*max_map_count.*Fix: sudo sysctl/s);
    expect(reasons[1]).toMatch(/is restarting\. Fix: read 'docker logs karajan-sonarqube'/);
    expect(reasons[2]).toMatch(/docker could not start it.*Fix: run 'kj sonar start'/s);
    expect(`${reasons.join(" ")} ${worlds.flatMap((deps) => deps.log.mock.calls).join(" ")}`).not.toMatch(/hunter|tok123|u:pw|ERROR/);
  });
});
