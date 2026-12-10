// HU-5570: the migrations move the Sonar secrets out of the kj ymls into the Karajan home, keeping each file's comments.
import { existsSync, mkdirSync, mkdtempSync, promises, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config/loader.js";
import { resolveSonarToken } from "../../src/sonar/config-resolver.js";
import { migrateHomeSecrets, migrateProjectSecrets } from "../../src/sonar/migrate-secrets.js";

let home, project;
const creds = () => join(home, "sonar-credentials.json"), readCreds = () => (existsSync(creds()) ? JSON.parse(readFileSync(creds(), "utf8")) : null);
const cloudFile = () => join(home, "sonarcloud.token"), readCloud = () => (existsSync(cloudFile()) ? readFileSync(cloudFile(), "utf8").trim() : null);
const globalYml = () => join(home, "kj.config.yml"), projectYml = () => join(project, ".karajan", "kj.config.yml");
const localYml = () => join(project, ".karajan", "kj.config.local.yml"), read = (file) => readFileSync(file, "utf8");
const write = (file, text) => { writeFileSync(file, text); return text; }; // the text written, for the assertions

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kj-migrate-secrets-"));
  project = join(home, "repo");
  mkdirSync(join(project, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "KJ_SONARCLOUD_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
  return () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); };
});

const TOK = "MARKER_TOK", PASS = "MARKER_PASS", OTHER = "MARKER_OTHER"; // constants: no literal reads as a hardcoded secret
const block = (entries) => entries.map(([key, value]) => `  ${key}: ${value}\n`).join("");

it("moves the global yml's secrets to the home and keeps every other line byte for byte", async () => {
  const before = "# my kj\ncoder: claude\nsonarqube:   # the server\n  host: http://localhost:9000\n  # the token\n";
  const after = "\n# end\nroles:\n    coder:    # four spaces, two once re-serialized\n        model: x\n";
  writeFileSync(globalYml(), `${before}${block([["token", `${TOK}  # trailing`], ["admin_password", `"${PASS}"`]])}${after}`);
  const lines = await migrateHomeSecrets();
  expect([readCreds(), read(globalYml())]).toEqual([{ token: TOK, password: PASS }, `${before}${after}`]);
  expect(lines).toEqual([`${globalYml()}: sonarqube.token, sonarqube.admin_password moved to the Karajan home`]);
});

const HAND = "remove it from this file by hand, kj cannot cut it out keeping every other line as it is";
const SHADOWED = "stays, not in effect here as the local yml sets it: remove it by hand";
it.each([
  ["a flow mapping", `# top\nsonarcloud: {token: ${TOK}, organization: o} # c\ncoder: claude\n`, `sonarcloud.token kept in the Karajan home; ${HAND}`, null, undefined, TOK],
  ["an anchored section", `sonarqube: &s\n${block([["token", TOK]])}`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a section another setting aliases", `sonarqube: &s\n${block([["token", TOK], ["host", "h"]])}mirror: *s\n`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["an anchor an alias uses", `sonarqube:\n${block([["token", `&t ${TOK}`]])}mirror: *t\n`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a merge key it overrides", `d: &d\n${block([["token", OTHER]])}sonarqube:\n  <<: *d\n${block([["token", TOK]])}`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a %YAML 1.1 value kj's loader reads as text", `%YAML 1.1\n---\nsonarqube:\n${block([["admin_password", "on"]])}`, "sonarqube.admin_password stays, two YAML parsers read its value differently: move it by hand", null],
  ["a repo token differing from the global yml's", `sonarqube:\n${block([["token", OTHER]])}`, "sonarqube.token stays, it differs from the one in effect (ADR 0078)", null, `sonarqube:\n${block([["token", TOK]])}`],
])("leaves a yml with %s byte-identical and names the secret that stays", async (_, text, named, homeCreds, repo, homeCloud = null) => {
  writeFileSync(globalYml(), text);
  if (repo) writeFileSync(projectYml(), repo); // the global yml is then the one in effect, the project yml the one judged
  const [yml, lines] = repo ? [projectYml(), await migrateProjectSecrets(project)] : [globalYml(), await migrateHomeSecrets()];
  expect([read(yml), readCreds(), readCloud()]).toEqual([repo ?? text, homeCreds, homeCloud]);
  expect(lines).toEqual([`${yml}: ${named}`]);
});

it("moves a repo yml secret equal to the one in effect, keeps a differing one untouched and names it: the token in effect stays", async () => {
  writeFileSync(globalYml(), `sonarqube:\n${block([["token", TOK], ["admin_password", PASS]])}`);
  writeFileSync(projectYml(), `# team\nsonarqube:\n${block([["token", OTHER], ["admin_password", PASS]])}`);
  const local = write(localYml(), `sonarqube:\n${block([["token", TOK]])}`); // over the project's token, which stays as this one sets it and differs: so this one stays too
  const effective = async () => resolveSonarToken((await loadConfig(project)).config);
  expect(await effective()).toBe(TOK);
  const lines = await migrateProjectSecrets(project);
  expect([await effective(), read(projectYml()), read(localYml()), readCreds()]).toEqual([TOK, `# team\nsonarqube:\n${block([["token", OTHER]])}`, local, { password: PASS }]);
  expect(lines).toEqual([`${projectYml()}: sonarqube.admin_password moved to the Karajan home; sonarqube.token ${SHADOWED}`, `${localYml()}: sonarqube.token stays, it differs from the one in effect (ADR 0078)`]);
});

it("moves a repo secret with nothing in effect, never one the local yml empties, moves sonarcloud.token to its home file, an emptied section stays a mapping", async () => {
  writeFileSync(projectYml(), `sonarcloud: # cloud\n${block([["token", TOK]])}sonarqube:\n${block([["token", TOK]])}`);
  writeFileSync(localYml(), `sonarqube:\n${block([["token", '""'], ["admin_password", PASS]])}reviewer: codex\n`); // its empty token over the project's
  const lines = await migrateProjectSecrets(project);
  expect([readCreds(), readCloud(), read(projectYml()), read(localYml())]).toEqual([{ password: PASS }, TOK, `sonarcloud: {} # cloud\nsonarqube:\n${block([["token", TOK]])}`, `sonarqube:\n${block([["token", '""']])}reviewer: codex\n`]);
  expect(lines).toEqual([`${projectYml()}: sonarcloud.token moved to the Karajan home; sonarqube.token ${SHADOWED}`, `${localYml()}: sonarqube.admin_password moved to the Karajan home`]);
});

it.each([
  ["the home cannot keep a secret", creds, `not json ${OTHER}`],
  ["kj cannot parse the project yml the local one outranks", projectYml, `sonarqube:\n${block([["token", "*lost"]])}`],
  ["kj cannot parse the local yml, which may set the project yml's key", localYml, `sonarqube:\n${block([["token", "*lost"]])}`],
])("leaves every yml byte-identical and names the file to fix when %s", async (_, broken, text) => {
  writeFileSync(projectYml(), `sonarqube:\n${block([["token", TOK]])}`);
  writeFileSync(localYml(), `sonarqube:\n${block([["admin_password", PASS]])}`);
  writeFileSync(broken(), text); // the credentials, or one of the ymls itself
  const ymls = () => [read(projectYml()), read(localYml())], before = ymls();
  const failure = await migrateProjectSecrets(project).catch((err) => err);
  expect(failure.message).toContain(broken());
  [TOK, PASS, OTHER].forEach((value) => expect(failure.message).not.toContain(value));
  expect(ymls()).toEqual(before);
});

it("leaves a yml byte-identical, its secret already home, when its write fails, and throws without a value", async () => {
  const text = write(globalYml(), `# mine\nsonarqube:\n${block([["token", TOK]])}`), { rename } = promises;
  vi.spyOn(promises, "rename").mockImplementationOnce(rename).mockRejectedValueOnce(new Error("ENOSPC: no space left on device")); // the home's write, then the yml's
  const failure = await migrateHomeSecrets().catch((err) => err);
  expect([failure.message, read(globalYml()), readCreds()]).toEqual(["ENOSPC: no space left on device", text, { token: TOK }]);
});

it("returns an empty list with nothing to do, a falsy value being no secret as for the resolver, and names a yml it cannot parse, left untouched", async () => {
  const falsy = write(globalYml(), `coder: claude\nsonarqube:\n${block([["token", "false"], ["admin_password", "0"]])}`);
  expect([await migrateHomeSecrets(), read(globalYml()), readCreds()]).toEqual([[], falsy, null]);
  const duplicated = write(projectYml(), `sonarqube:\n${block([["token", TOK], ["token", ""]])}`);
  const clean = write(localYml(), "coder: claude\n");
  const lines = await migrateProjectSecrets(project);
  expect([read(projectYml()), read(localYml())]).toEqual([duplicated, clean]);
  expect(lines).toEqual([`${projectYml()}: not valid YAML, left as it is`]);
});
