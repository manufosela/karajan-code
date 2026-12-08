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
const globalYml = () => join(home, "kj.config.yml"), projectYml = () => join(project, ".karajan", "kj.config.yml");
const localYml = () => join(project, ".karajan", "kj.config.local.yml"), read = (file) => readFileSync(file, "utf8");
const write = (file, text) => { writeFileSync(file, text); return text; }; // the text written, for the assertions

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kj-migrate-secrets-"));
  project = join(home, "repo");
  mkdirSync(join(project, ".karajan"), { recursive: true });
  vi.stubEnv("KARAJAN_HOME", home);
  for (const key of ["KJ_HOME", "KJ_SONAR_TOKEN", "SONAR_TOKEN", "KJ_SONAR_ADMIN_PASSWORD"]) vi.stubEnv(key, "");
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
it.each([
  ["a flow mapping", `# top\nsonarcloud: {token: ${TOK}, organization: o} # c\ncoder: claude\n`, `sonarcloud.token (no reader uses it); ${HAND}`, null],
  ["an anchored section", `sonarqube: &s\n${block([["token", TOK]])}`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a section another setting aliases", `sonarqube: &s\n${block([["token", TOK], ["host", "h"]])}mirror: *s\n`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["an anchor an alias uses", `sonarqube:\n${block([["token", `&t ${TOK}`]])}mirror: *t\n`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a merge key it overrides", `d: &d\n${block([["token", OTHER]])}sonarqube:\n  <<: *d\n${block([["token", TOK]])}`, `sonarqube.token kept in the Karajan home; ${HAND}`, { token: TOK }],
  ["a %YAML 1.1 value kj's loader reads as text", `%YAML 1.1\n---\nsonarqube:\n${block([["admin_password", "on"]])}`, "sonarqube.admin_password stays, two YAML parsers read its value differently: move it by hand", null],
])("leaves a yml with %s byte-identical and names the secret to remove by hand", async (_, text, named, home) => {
  writeFileSync(globalYml(), text);
  const lines = await migrateHomeSecrets();
  expect([read(globalYml()), readCreds()]).toEqual([text, home]);
  expect(lines).toEqual([`${globalYml()}: ${named}`]);
});

it("moves a repo yml secret equal to the one in effect, keeps a differing one untouched and names it: the token in effect stays", async () => {
  writeFileSync(globalYml(), `sonarqube:\n${block([["token", TOK], ["admin_password", PASS]])}`);
  writeFileSync(projectYml(), `# team\nsonarqube:\n${block([["token", OTHER], ["admin_password", PASS]])}`);
  const local = write(localYml(), `sonarqube:\n${block([["token", TOK]])}`); // the global's token over the project's, which differs and stays: so does this one
  const effective = async () => resolveSonarToken((await loadConfig(project)).config);
  expect(await effective()).toBe(TOK);
  const lines = await migrateProjectSecrets(project);
  expect([await effective(), read(projectYml()), read(localYml()), readCreds()]).toEqual([TOK, `# team\nsonarqube:\n${block([["token", OTHER]])}`, local, { password: PASS }]);
  const stays = "sonarqube.token stays, it differs from the one in effect (ADR 0078)";
  expect(lines).toEqual([`${projectYml()}: sonarqube.admin_password moved to the Karajan home; ${stays}`, `${localYml()}: ${stays}`]);
});

it("moves a repo secret with nothing in effect, drops sonarcloud.token sending nothing home, an emptied section stays a mapping", async () => {
  writeFileSync(projectYml(), `sonarcloud:\n${block([["token", TOK], ["organization", "o"]])}`);
  writeFileSync(localYml(), `sonarqube: # sonar\n${block([["admin_password", PASS]])}reviewer: codex\n`);
  const lines = await migrateProjectSecrets(project);
  expect([readCreds(), read(projectYml()), read(localYml())]).toEqual([{ password: PASS }, `sonarcloud:\n${block([["organization", "o"]])}`, "sonarqube: {} # sonar\nreviewer: codex\n"]);
  expect(lines).toEqual([`${projectYml()}: sonarcloud.token removed (no reader uses it)`, `${localYml()}: sonarqube.admin_password moved to the Karajan home`]);
});

it.each([
  ["the home cannot keep a secret", creds, `not json ${OTHER}`],
  ["kj cannot parse the project yml the local one outranks", projectYml, "sonarqube:\n  token: *lost\n"],
])("leaves every yml byte-identical and names the file to fix when %s", async (_, broken, text) => {
  writeFileSync(projectYml(), `sonarqube:\n${block([["token", TOK]])}`);
  writeFileSync(broken(), text); // the credentials, or the project yml itself
  writeFileSync(localYml(), `sonarqube:\n${block([["admin_password", PASS]])}`);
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

it("returns an empty list with nothing to do, and names a yml it cannot parse, left untouched", async () => {
  writeFileSync(globalYml(), "coder: claude\n");
  expect(await migrateHomeSecrets()).toEqual([]);
  const duplicated = write(projectYml(), `sonarqube:\n${block([["token", TOK], ["token", ""]])}`);
  writeFileSync(localYml(), `sonarcloud:\n${block([["token", TOK]])}`); // no Sonar secret to judge against the project yml
  const lines = await migrateProjectSecrets(project);
  expect([read(projectYml()), read(localYml())]).toEqual([duplicated, "sonarcloud: {}\n"]);
  expect(lines).toEqual([`${projectYml()}: not valid YAML, left as it is`, `${localYml()}: sonarcloud.token removed (no reader uses it)`]);
});
