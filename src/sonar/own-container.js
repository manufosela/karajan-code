// HU-5199: one docker inspect says whether the local Sonar is kj's container, reachable on kj's docker network.
import { runCommand } from "../utils/process.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "host.docker.internal"]);

export function parseInspect(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null; // not what inspect prints: kj cannot tell
  }
}

// null unless the container `name` publishes `containerPort` on the port of the local `host`.
async function publishedBy({ host, name, containerPort, run = runCommand }) {
  const url = URL.canParse(host) ? new URL(host) : null;
  if (!url || !LOCAL_HOSTS.has(url.hostname)) return null;
  const res = await run("docker", ["inspect", "-f", "{{json .NetworkSettings}}", name]);
  const settings = res.exitCode === 0 ? parseInspect(res.stdout) : null;
  const bindings = settings?.Ports?.[`${containerPort}/tcp`];
  return bindings?.some((binding) => binding.HostPort === (url.port || "80")) ? { url, settings, bindings } : null;
}

/** @returns {Promise<string | null>} the URL of `host` on kj's network, or null when kj cannot tell it is its own. */
export async function kjContainerUrl({ host, name, network, run }) {
  const own = await publishedBy({ host, name, containerPort: 9000, run });
  if (!own?.settings.Networks?.[network]) return null;
  return `http://${name}:9000${own.url.pathname.replace(/\/+$/, "")}`;
}

/** @returns {Promise<boolean>} the server at `host` is the container `name`, published beyond loopback. */
export async function isExposedOwnContainer(server) {
  const own = await publishedBy(server);
  return Boolean(own?.bindings.some((binding) => !["127.0.0.1", "::1"].includes(binding.HostIp)));
}

const warned = new Set();

/** Said once per process and container, on stderr. */
export function warnExposed(name, step) {
  if (warned.has(name)) return;
  warned.add(name);
  process.stderr.write(`kj: ${name} publishes its port beyond 127.0.0.1. Run '${step}' (volumes kept; compose recreates it).\n`);
}
