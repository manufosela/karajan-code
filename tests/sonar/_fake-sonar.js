// HU-5157: a fake kj home and a fake Sonar server, new for each test.
import { afterEach, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { __resetRenewedSonarTokensForTests } from "../../src/sonar/config-resolver.js";

export const HOST = "http://localhost:9000";
const ENV = ["KARAJAN_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_USER", "KJ_SONAR_ADMIN_PASSWORD"];
export const tokenIs = (token) => ({ token });
export const answer = (status, body) => ({ status, text: async () => JSON.stringify(body) });
export const VALID = answer(200, { valid: true });

/** { home, calls, logins, generated }: a server that knows `logins` ("user:pass" → answer; a token is a user with no pass) and rejects the rest. */
export const sonar = {};
export const inHome = (name) => path.join(sonar.home, name);

async function fakeSonar(url, { headers }) {
  const { pathname } = new URL(url);
  const login = Buffer.from(headers.Authorization.split(" ")[1], "base64").toString();
  sonar.calls.push(`${pathname} ${login}`);
  if (pathname.endsWith("/generate")) return sonar.generated;
  const known = sonar.logins[login];
  if (known === "down") throw new Error("ECONNREFUSED");
  return known ?? answer(200, { valid: false });
}

export function useFakeSonar() {
  beforeEach(() => {
    for (const k of ENV) vi.stubEnv(k, undefined);
    sonar.home = process.env.KARAJAN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sonar-renew-"));
    fs.writeFileSync(inHome("sonar.admin-password"), "rotated\n");
    sonar.calls = [];
    sonar.logins = { "admin:rotated": VALID, "good:": VALID };
    sonar.generated = answer(200, tokenIs("fresh"));
    vi.stubGlobal("fetch", fakeSonar);
    __resetRenewedSonarTokensForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(sonar.home, { recursive: true, force: true });
  });
}
