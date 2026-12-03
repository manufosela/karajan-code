// HU-5308 — loopback by default; K_SERVICE (Cloud Run) binds 0.0.0.0; --host and HOST override.
import { describe, it, expect } from "vitest";
import { resolveBindHost, reachabilityNotice } from "../../packages/console/src/bind-host.js";

describe("resolveBindHost", () => {
  it("defaults to loopback outside Cloud Run", () => {
    expect(resolveBindHost({ argHost: undefined, env: {} })).toBe("127.0.0.1");
  });

  it("K_SERVICE (Cloud Run) binds 0.0.0.0", () => {
    expect(resolveBindHost({ argHost: undefined, env: { K_SERVICE: "karajan-console" } })).toBe("0.0.0.0");
  });

  it("an empty K_SERVICE is not Cloud Run and keeps loopback", () => {
    expect(resolveBindHost({ argHost: undefined, env: { K_SERVICE: "   " } })).toBe("127.0.0.1");
  });

  it("--host wins over HOST and K_SERVICE", () => {
    expect(resolveBindHost({ argHost: "192.168.1.10", env: { HOST: "10.0.0.1", K_SERVICE: "svc" } })).toBe("192.168.1.10");
  });

  it("HOST wins over the default and K_SERVICE; an empty value is not a choice", () => {
    expect(resolveBindHost({ argHost: undefined, env: { HOST: "10.0.0.1", K_SERVICE: "svc" } })).toBe("10.0.0.1");
    expect(resolveBindHost({ argHost: "", env: { HOST: "  " } })).toBe("127.0.0.1");
  });
});

describe("reachabilityNotice", () => {
  it("is silent on loopback", () => {
    expect(reachabilityNotice("127.0.0.1")).toBeNull();
    expect(reachabilityNotice("::1")).toBeNull();
  });

  it("says the web UI and /api/status are public and every other /api route needs an identity", () => {
    expect(reachabilityNotice("0.0.0.0")).toBe(
      "karajan-console is reachable from the network (bound to 0.0.0.0): the web UI and /api/status are public; every other /api route requires a verified identity",
    );
  });
});
