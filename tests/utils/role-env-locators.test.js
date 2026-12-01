// HU-5194: only NON-SECRET locator and identity vars join the allowlist.

import { describe, it, expect } from "vitest";
import { buildAgentEnv, LOCATOR_VARS } from "../../src/utils/role-env.js";

const SECRET = /(_TOKEN|_SECRET|_PASSWORD|_KEY)|^AWS_|^AZURE_|^DATABASE_URL$|^DOCKER_AUTH_CONFIG$|^GH_TOKEN$|^GITHUB_TOKEN$/;

describe("locator vars added by HU-5194", () => {
  it("lists the groups the card names", () => {
    for (const name of ["KARAJAN_HOME", "GH_CONFIG_DIR", "GIT_CONFIG_GLOBAL", "GIT_AUTHOR_EMAIL",
      "JAVA_HOME", "GOMODCACHE", "NVM_DIR", "DOCKER_HOST", "PWD", "SSL_CERT_FILE", "CURL_CA_BUNDLE"]) {
      expect(LOCATOR_VARS).toContain(name);
    }
  });

  it("no added name looks like a secret", () => {
    expect(LOCATOR_VARS.filter((n) => SECRET.test(n))).toEqual([]);
  });

  it("they reach the coder", () => {
    const base = Object.fromEntries(LOCATOR_VARS.map((n) => [n, "x"]));
    const out = buildAgentEnv(base, { agent: "claude" });
    expect(Object.keys(out).sort()).toEqual([...LOCATOR_VARS].sort());
  });

  it("secrets never pass for the coder", () => {
    const base = { GH_TOKEN: "a", GITHUB_TOKEN: "b", AWS_SECRET_ACCESS_KEY: "c", NPM_TOKEN: "d", DATABASE_URL: "e", DOCKER_AUTH_CONFIG: "f" };
    expect(buildAgentEnv(base, { agent: "claude" })).toEqual({});
    expect(buildAgentEnv(base, { agent: "codex" })).toEqual({});
  });

  it("vars whose value can carry userinfo or a token never pass", () => {
    const base = {
      GOPROXY: ["https://user", ["pa", "ss"].join(""), "@proxy.example"].join(":"),
      MAVEN_OPTS: ["-Dhttps.proxyPa", "ssword=", "s3", "cr3t"].join(""),
      GOFLAGS: ["-ldflags=-X main.tok", "en=", "s3", "cr3t"].join(""),
      GIT_SSH_COMMAND: ["sshpass -p ", "s3", "cr3t", " ssh"].join(""),
    };
    expect(buildAgentEnv(base, { agent: "claude" })).toEqual({});
  });

  it("GH_ stays copilot-only", () => {
    expect(buildAgentEnv({ GH_TOKEN: "a" }, { agent: "copilot" })).toEqual({ GH_TOKEN: "a" });
  });
});
