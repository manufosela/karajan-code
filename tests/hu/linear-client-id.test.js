// HU-5628: edges of the client-id step and of kj init's board question the tester's suite leaves out.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { ensureLinearClientId } from "../../src/hu/linear-client-id.js";
import { askBoardBackend } from "../../src/commands/init-board.js";
const CLIENT = ["MARKER", "CLIENT", "EDGE"].join("_"), wizard = (backend) => ({ select: vi.fn(async (_q, options) => backend ?? options[0].value), input: vi.fn(async () => CLIENT), confirm: vi.fn(async () => true) });
let root, board, logger;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "kj-linear-client-id-")); mkdirSync(join(root, ".karajan")); board = join(root, ".karajan", "board.yml"); logger = { info: vi.fn(), warn: vi.fn() }; return () => rmSync(root, { recursive: true, force: true }); });
it("keeps the stored tokens and says a failed kj login linear without throwing", async () => {
  writeFileSync(join(root, "linear-credentials.json"), JSON.stringify({ refresh_token: "r" }), { mode: 0o600 }); const print = vi.fn(), login = async () => { throw new Error("port busy"); };
  await ensureLinearClientId({ env: { KARAJAN_HOME: root }, tty: true, wizard: wizard(), print, login });
  expect([JSON.parse(readFileSync(join(root, "linear-credentials.json"), "utf8")), print.mock.calls.join("\n")]).toEqual([{ refresh_token: "r", client_id: CLIENT }, expect.stringMatching(/kj login linear failed: port busy/)]);
});
it("kj hu backend linear --json without credentials keeps stdout one JSON document: the setup lines go to stderr", () => {
  const r = spawnSync(process.execPath, [resolve("bin/kj.js"), "hu", "backend", "linear", "--team", "TRI", "--json"], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: root, KARAJAN_HOME: root, LINEAR_CLIENT_ID: "", LINEAR_API_KEY: "", KJ_NO_UPDATE_CHECK: "1" } });
  expect([r.status, JSON.parse(r.stdout).backend, r.stderr]).toEqual([0, "linear", expect.stringMatching(/export LINEAR_CLIENT_ID=[\s\S]*⚠ Linear needs credentials/)]);
});
it.each([
  ["an explicit local turns a remote board off", "backend: github\nrepo: o/r\n", "local", "backend: local\n", /^$/],
  ["a plain Enter (the first option) keeps the current board untouched", "backend: github\nrepo: o/r\n", undefined, "backend: github\nrepo: o/r\n", /^$/],
  ["a board that cannot be turned on is said, the current one stays", "backend: local\n", "github", "backend: local\n", /board stays local, github could not be turned on/],
  ["an unreadable board.yml is said and left as it is", "backend: jira\n", "local", "backend: jira\n", /Board question skipped/],
])("kj init: %s", async (_label, before, choice, after, warning) => {
  writeFileSync(board, before);
  await askBoardBackend(wizard(choice), logger, { projectDir: root });
  expect([readFileSync(board, "utf8"), logger.warn.mock.calls.join("\n")]).toEqual([after, expect.stringMatching(warning)]);
});
it("kj init in personal mode, the HU Board on, asks no board: a shared board is a team file, .gitignore stays untouched", async () => {
  execFileSync("git", ["init", "-q", root]); writeFileSync(join(root, ".git", "info", "exclude"), ".karajan/\n");
  await askBoardBackend({ ...wizard(), select: () => expect.unreachable("kj init asked which board holds the stories") }, logger, { projectDir: root, personal: true });
  expect([existsSync(join(root, ".gitignore")), existsSync(board), logger.info.mock.calls.join("\n")]).toEqual([false, false, expect.stringMatching(/team file[\s\S]*kj hu backend/)]);
});
