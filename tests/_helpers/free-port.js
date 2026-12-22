// HU-5995: asks the OS for a port free on loopback, so concurrent suites never collide on a fixed one.
import { createServer } from "node:http";

const NO_IPV6 = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);
const listenOn = (port, host) => new Promise((done, fail) => {
  const server = createServer().once("error", fail).listen({ port, host, ipv6Only: host === "::1" }, () => done(server));
});
const closeServer = (server) => new Promise((done) => server.close(done));

const isFreeOn = async (port, host, allowMissingIpv6) => {
  try {
    await closeServer(await listenOn(port, host));
    return true;
  } catch (err) {
    if (err.code === "EADDRINUSE") return false;
    if (allowMissingIpv6 && host === "::1" && NO_IPV6.has(err.code)) return true;
    throw err;
  }
};

export async function freePort(hosts) {
  const list = hosts ?? ["127.0.0.1", "::1"];
  const allowMissingIpv6 = !hosts;
  for (let i = 0; i < 64; i += 1) {
    const probe = await listenOn(0, list[0]);
    const { port } = probe.address();
    await closeServer(probe);
    if ((await Promise.all(list.slice(1).map((host) => isFreeOn(port, host, allowMissingIpv6)))).every(Boolean)) return port;
  }
  throw new Error(`No free port found on ${list.join(", ")}`);
}
