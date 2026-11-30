// HU-5156: a review needs a Sonar that is UP, not one that merely answers. kj waits,
// restarts its OWN stuck container once, and a failure names the cause and ONE fix.
import { runCommand } from "../utils/process.js";
import { checkVmMaxMapCount, sonarUp } from "./manager.js";
const [READY_MS, POLL_MS] = [180_000, 3000];
async function probeStatus(host, seconds) {
  const res = await runCommand("curl", ["-s", "--max-time", String(seconds), `${host}/api/system/status`]);
  try { return JSON.parse(res.stdout).status ?? null; } catch { return null; /* not answering JSON yet */ }
}
const defaultDeps = (seconds) => ({
  probe: (host) => probeStatus(host, seconds),
  docker: (args) => runCommand("docker", args, { timeout: 120_000 }),
  up: sonarUp,
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: Date.now,
  log: (message) => process.stderr.write(`${message}\n`),
  mapCount: () => checkVmMaxMapCount(process.platform),
});
// No text from container logs or docker output is ever printed; a URL shows as its origin only.
const origin = (host) => (URL.canParse(host) && new URL(host).origin !== "null" ? new URL(host).origin : "the configured host");
async function waitUntilUp(ctx) {
  const deadline = ctx.deps.now() + ctx.boundMs;
  for (;;) {
    const status = await ctx.deps.probe(ctx.host);
    if (status === "UP" || status === "DB_MIGRATION_NEEDED" || ctx.deps.now() >= deadline) return status;
    if (!ctx.said) ctx.deps.log(`sonar: SonarQube is starting at ${origin(ctx.host)}, kj waits (up to ${ctx.boundMs / 1000}s)`);
    ctx.said = true;
    await ctx.deps.sleep(POLL_MS);
  }
}
// Own = local server published by the RUNNING container with the configured name.
async function isOwnServer({ deps, host, name, external }) {
  if (external) return false;
  const url = new URL(host);
  if (!["localhost", "127.0.0.1", "host.docker.internal"].includes(url.hostname)) return false;
  const res = await deps.docker(["port", name, "9000"]);
  return res.exitCode === 0 && res.stdout.split("\n").some((line) => line.trim().endsWith(`:${url.port || 80}`));
}
const START_FAILURES = [
  [/ENOENT|command not found|not recognized/i, "docker is not installed. Fix: install Docker (https://docs.docker.com/get-docker/)"],
  [/cannot connect to the docker daemon|docker daemon is not running|permission denied.*docker/i, "the docker daemon is not running or not accessible. Fix: start it and check that 'docker info' works"],
  [/port is already allocated|address already in use/i, "the SonarQube port is in use by another process. Fix: stop the process that holds port 9000"],
];
// Known causes looked up in the container logs: only our own constant text comes out.
const LOG_CAUSES = [
  [/max_map_count/, "vm.max_map_count is too low", async (deps) => (await deps.mapCount()).fix],
  [/UnknownHostException|getLocalHost/, "it cannot resolve its own hostname"],
  [/No space left on device/, "the disk is full", () => "free disk space"],
  [/java\.lang\.OutOfMemoryError/, "it ran out of memory", () => "give docker more memory"],
];
async function containerCause({ deps, name }) {
  const state = (await deps.docker(["inspect", "-f", "{{.State.Status}}", name])).stdout?.trim();
  if (!["exited", "restarting", "dead"].includes(state)) return null;
  const logs = await deps.docker(["logs", "--tail", "50", name]);
  const [, cause, remedy] = LOG_CAUSES.find(([pattern]) => pattern.test(`${logs.stdout}\n${logs.stderr}`)) ?? [];
  const fix = (await remedy?.(deps)) ?? `read 'docker logs ${name}' and repair that error`;
  return `container "${name}" is ${[state, cause].filter(Boolean).join(": ")}. Fix: ${fix}`;
}
// `detail` is docker's output: matched against known failures, never printed.
async function diagnose(ctx, { summary, fix, detail = "" }) {
  if (ctx.external) return `external SonarQube at ${origin(ctx.host)} is not ready (${summary}). Fix: start that server, or correct sonarqube.host`;
  const known = START_FAILURES.find(([pattern]) => pattern.test(detail));
  if (known) return known[1];
  return (await containerCause(ctx)) ?? `SonarQube at ${origin(ctx.host)} is not ready (${summary}). Fix: ${fix}`;
}
/** @returns {Promise<{ok: true, host: string} | {ok: false, reason: string}>} */
export async function ensureSonarReady({ host, sonarqube = {}, deps: overrides = {} }) {
  const deps = { ...defaultDeps(Number(sonarqube.timeouts?.healthcheck_seconds) || 5), ...overrides };
  const boundMs = Number(sonarqube.timeouts?.ready_ms) > 0 ? Number(sonarqube.timeouts.ready_ms) : READY_MS;
  const ctx = { deps, host, boundMs, said: false, external: sonarqube.external === true, name: sonarqube.container_name || "karajan-sonarqube" };
  if (!(await deps.probe(host))) {
    if (ctx.external) return { ok: false, reason: await diagnose(ctx, { summary: "it does not answer" }) };
    const start = await deps.up(host);
    const failure = { summary: "docker could not start it", fix: "run 'kj sonar start' to see docker's error", detail: `${start.stderr}\n${start.stdout}` };
    if (start.exitCode !== 0) return { ok: false, reason: await diagnose(ctx, failure) };
    ctx.host = start.reusedHost ?? host;
  }
  let status = await waitUntilUp(ctx);
  if (status !== "UP" && status !== "DB_MIGRATION_NEEDED" && await isOwnServer(ctx)) {
    deps.log(`sonar: kj's container "${ctx.name}" is stuck, restarting it once`);
    await deps.docker(["restart", ctx.name]);
    status = await waitUntilUp(ctx);
  }
  if (status === "UP") return { ok: true, host: ctx.host };
  if (status === "DB_MIGRATION_NEEDED") return { ok: false, reason: `SonarQube needs a database migration. Fix: open ${origin(ctx.host)}/setup and run it` };
  const seen = ["STARTING", "DOWN", "RESTARTING", "DB_MIGRATION_RUNNING"].includes(status) ? status : "unknown";
  return { ok: false, reason: await diagnose(ctx, { summary: `status ${seen} after ${boundMs / 1000}s`, fix: `read 'docker logs ${ctx.name}'` }) };
}
