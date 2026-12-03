// HU-5308 — where the console listens: loopback by default; Cloud Run (K_SERVICE) needs 0.0.0.0.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const nonEmpty = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** Precedence: --host, HOST, 0.0.0.0 on Cloud Run (K_SERVICE), loopback. */
export function resolveBindHost({ argHost, env }) {
  return nonEmpty(argHost) ?? nonEmpty(env.HOST) ?? (nonEmpty(env.K_SERVICE) === undefined ? "127.0.0.1" : "0.0.0.0");
}

/** The line to print when the bound host is reachable from the network, null on loopback. */
export function reachabilityNotice(host) {
  if (LOOPBACK_HOSTS.has(host)) return null;
  return `karajan-console is reachable from the network (bound to ${host}): the web UI and /api/status are public; every other /api route requires a verified identity`;
}
