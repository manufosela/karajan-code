// HU-5557: the Sonar secret writeConfig strips stays in effect from the home's credentials, or the config is left as it was.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeConfig } from "../../src/config/loader.js";
import { resolveSonarCredentials, resolveSonarToken, resolveSonarTokenAsync } from "../../src/sonar/config-resolver.js";
const MARK_T = "MARKER_T", MARK_P = "MARKER_P"; // the yml's Sonar token and admin password
let home, creds; // a Karajan home no env var adds a Sonar secret to, and its credentials file
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "kj-keep-")); creds = join(home, "sonar-credentials.json"); vi.stubEnv("KARAJAN_HOME", home); });
beforeEach(() => { for (const key of ["KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, ""); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });
const write = (held, yml = join(home, "kj.config.yml")) => { for (const [file, value] of Object.entries(held)) writeFileSync(join(home, file), value); return writeConfig(yml, { sonarqube: { token: MARK_T, admin_password: MARK_P } }); };
it("keeps a project yml's secret (0600) only where the home holds none, never over one it holds, and names that one", async () => {
  const result = await write({ "sonar.token": "MARKER_OLD_T" }, join(home, "repo", ".karajan", "kj.config.yml")); // the repo's yml, maybe someone else's
  expect([result.notKeptSecrets, await resolveSonarTokenAsync({}), (await resolveSonarCredentials({})).passwords]).toEqual([["sonarqube.token"], "MARKER_OLD_T", ["MARKER_P", "admin"]]);
  if (process.platform !== "win32") expect(statSync(creds).mode & 0o777).toBe(0o600);
});
it("keeps a password in a credentials file that already exists 0644, leaving it 0600 with its other fields", async () => {
  writeFileSync(creds, '{"user":"MARKER_U"}'); chmodSync(creds, 0o644); // left readable by an older kj or by hand
  await write({}); // the global yml
  expect(JSON.parse(readFileSync(creds, "utf8"))).toEqual({ user: "MARKER_U", token: MARK_T, password: MARK_P });
  if (process.platform !== "win32") expect(statSync(creds).mode & 0o777).toBe(0o600);
  expect(readdirSync(home).filter((file) => /\.(tmp|lock)$/.test(file))).toEqual([]); // no temp file or lock left behind
});
it("saves a config with no Sonar secret without ever reading or writing the home's credentials", async () => {
  const yml = join(home, "kj.config.yml"); const readFile = vi.spyOn(fsp, "readFile");
  expect(await writeConfig(yml, { coder: "codex", sonarqube: { host: "http://localhost:9000", token: "" } })).toEqual({ strippedSecrets: ["sonarqube.token"], notKeptSecrets: [] });
  expect([readFileSync(yml, "utf8"), readFile.mock.calls.filter(([file]) => file === creds), readdirSync(home)]).toEqual(["coder: codex\nsonarqube:\n  host: http://localhost:9000\n", [], ["kj.config.yml"]]);
});
it("leaves the config as it was when the home cannot keep a secret, naming the file, never the value", async () => {
  mkdirSync(creds); // a secret the home already holds is not copied, so only a distinct one reaches the file
  await write({ "sonar.token": "MARKER_T", "sonar.admin-password": "MARKER_P" });
  const error = await write({ "sonar.token": "MARKER_OLD_T", "kj.config.yml": "coder: claude\n" }).then(() => null, (err) => err);
  expect([error?.message.includes(creds), /MARKER/.test(error?.message), readFileSync(join(home, "kj.config.yml"), "utf8")]).toEqual([true, false, "coder: claude\n"]);
});
const denyRead = () => { const { readFile } = fsp; vi.spyOn(fsp, "readFile").mockImplementation((file, ...rest) => (file === creds ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) : readFile(file, ...rest))); };
it.each([["kj cannot read", denyRead, '{"user":"MARKER_U"}'], ["that is not JSON", () => {}, '{"token": MARKER_OLD_T}'], ["holding a JSON array", () => {}, '["MARKER_U"]']])("never replaces a credentials file %s with the new fields alone, and leaves the config as it was", async (_, setUp, held) => {
  writeFileSync(creds, held); setUp(); // its directory stays writable, so a rename could replace it
  const error = await write({ "kj.config.yml": "coder: claude\n" }).then(() => null, (err) => err);
  expect([error?.message.includes(creds), /MARKER/.test(inspect(error)), readFileSync(creds, "utf8"), readFileSync(join(home, "kj.config.yml"), "utf8")]).toEqual([true, false, held, "coder: claude\n"]);
});
it("keeps the yml's token in a tokenless home also while KJ_SONAR_TOKEN is set, and never over a held one", async () => {
  vi.stubEnv("KJ_SONAR_TOKEN", "MARKER_ENV_T");
  await write({}); // the global yml, a home with no token
  vi.stubEnv("KJ_SONAR_TOKEN", "");
  expect(await resolveSonarTokenAsync({})).toBe("MARKER_T");
  vi.stubEnv("KJ_SONAR_TOKEN", "MARKER_ENV_T");
  expect((await write({ "sonar-credentials.json": '{"token":"MARKER_OLD_T"}' })).notKeptSecrets).toEqual(["sonarqube.token"]);
  vi.stubEnv("KJ_SONAR_TOKEN", "");
  expect(await resolveSonarTokenAsync({})).toBe("MARKER_OLD_T");
});
it("keeps the saved yml's token in effect over a different SONAR_TOKEN, which applies only when nothing else is set", async () => {
  vi.stubEnv("SONAR_TOKEN", "MARKER_ENV_T");
  expect([resolveSonarToken({}), await resolveSonarTokenAsync({})]).toEqual(["MARKER_ENV_T", "MARKER_ENV_T"]);
  await write({}); // the yml's token goes to a tokenless home
  expect([resolveSonarToken({}), await resolveSonarTokenAsync({})]).toEqual([MARK_T, MARK_T]);
});
it("keeps the yml's password in a passwordless home also while KJ_SONAR_ADMIN_PASSWORD is set, and never over a held one", async () => {
  vi.stubEnv("KJ_SONAR_ADMIN_PASSWORD", "MARKER_ENV_P");
  await write({}); // the global yml, a home with no password
  vi.stubEnv("KJ_SONAR_ADMIN_PASSWORD", "");
  expect((await resolveSonarCredentials({})).passwords).toEqual(["MARKER_P", "admin"]);
  vi.stubEnv("KJ_SONAR_ADMIN_PASSWORD", "MARKER_ENV_P");
  expect((await write({ "sonar-credentials.json": '{"password":"MARKER_OLD_P"}' })).notKeptSecrets).toEqual(["sonarqube.admin_password"]);
  vi.stubEnv("KJ_SONAR_ADMIN_PASSWORD", "");
  expect((await resolveSonarCredentials({})).passwords).toEqual(["MARKER_OLD_P", "admin"]);
});
