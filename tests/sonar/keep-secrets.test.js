// HU-5567 (ADR 0078): a repo yml's Sonar secret is judged against the one in effect, the outranking (global yml) value first.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepSonarSecrets } from "../../src/sonar/keep-secrets.js";

let home;
const creds = () => join(home, "sonar-credentials.json");
const readCreds = () => (existsSync(creds()) ? JSON.parse(readFileSync(creds(), "utf8")) : null);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kj-keep-secrets-"));
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const SAME = "MARKER_SAME", MINE = "MARKER_MINE", THEIRS = "MARKER_THEIRS", PASS = "MARKER_PASS"; // constants: no literal reads as a hardcoded secret

it("moves a repo yml token to the home when it equals the outranking one", async () => {
  expect(await keepSonarSecrets({ token: SAME }, { replace: false, outranking: { token: SAME } })).toEqual([]);
  expect(readCreds()).toEqual({ token: SAME });
});

it("leaves the home untouched and names the key when a repo yml secret differs from the outranking one", async () => {
  const skipped = await keepSonarSecrets({ token: MINE, admin_password: PASS }, { replace: false, outranking: { token: THEIRS } });
  expect(skipped).toEqual(["sonarqube.token"]);
  expect(readCreds()).toEqual({ password: PASS });
});
