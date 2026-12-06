// HU-5466 / HU-5481: kj test --retry refuses tests changed since kj recorded them, records the hash of each file as it is on disk, and its red check runs on the commit the tester started from, resolving workspace packages in that copy and never changing the coder's tree or its copy.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo;
const [TEST, HEAD_TEST, OLD_TEST, CONTRACT, VITEST, SRC, BASE_SRC] = ["tests/s.test.js", "// MARKER_HEAD\n", "// MARKER_OLD\n", ".karajan/harness/test-contract/HU-7.json", JSON.stringify({ devDependencies: { vitest: "^4" } }), "src.js", "// MARKER_BASE\n"];
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const read = (path, dir = repo) => readFileSync(join(dir, path), "utf8");
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const deps = (text, commits = false) => ({ resolveCardContext: async () => ({ huId: "HU-7", title: "slugify", acceptanceTests: [{ content: "Then kebab" }] }), assertAgentsAvailable: vi.fn(), resolveRagContext: vi.fn(), pinnedCommands: async () => ({}), takeCard: vi.fn(), runTestFiles: vi.fn(), createAgent: vi.fn(() => ({ runTask: async () => { put(TEST, text); if (commits) { git("add", "-A"); git("commit", "-qm", "tester"); } return { ok: true, provider: "agy" }; } })) });
const retry = (d, warn = vi.fn()) => testAuthorCommand({ config: { projectDir: repo, roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } } }, logger: { info: vi.fn(), warn, error: vi.fn() }, flags: { card: "HU-7", retry: true, taskFile: join(repo, ".karajan/findings.md") }, deps: d });
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-contract-")); put(TEST, HEAD_TEST); put(SRC, BASE_SRC); put(".gitignore", "node_modules/\n"); git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init");
  put(TEST, OLD_TEST); put(SRC, "// MARKER_CODER_SRC\n"); put(".karajan/findings.md", "MARKER_FINDING\n"); put(CONTRACT, JSON.stringify({ card: "HU-7", files: [{ path: TEST, sha256: sha(OLD_TEST) }] }));
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); });
it("refuses the retry and runs nothing when a contract test changed since kj test recorded it", async () => {
  put(TEST, "// MARKER_CODER\n"); const [contract, d] = [read(CONTRACT), deps("// MARKER_NEW\n")];
  expect([await retry(d), d.takeCard.mock.calls.length, d.createAgent.mock.calls.length, read(CONTRACT), read(TEST)]).toMatchObject([{ ok: false, error: expect.stringContaining(TEST) }, 0, 0, contract, "// MARKER_CODER\n"]);
});
it("records the sha256 of each file as it is on disk, also of a test the tester restored to its HEAD content", async () => {
  expect([await retry(deps(HEAD_TEST)), JSON.parse(read(CONTRACT)).files]).toEqual([expect.objectContaining({ ok: true }), [{ path: TEST, sha256: sha(HEAD_TEST) }]]);
});
it("red-checks a copy of the commit the tester started from, also when it commits the coder's changes, and refuses the retry, keeping its contract, when the run changes any file of that copy or of the coder's tree", async () => {
  put("package.json", VITEST); put("node_modules/d/index.js", ""); symlinkSync("gone", join(repo, "node_modules/x")); symlinkSync(tmpdir(), join(repo, "node_modules/y")); const [contract, d] = [read(CONTRACT), deps("// MARKER_NEW\n", true)]; let seen; // an installed package, a dangling link or one out of the project is no workspace package
  d.runTestFiles = ({ args, cwd }) => { seen = read(SRC, cwd); writeFileSync(join(cwd, TEST), "// MARKER_RUN\n"); writeFileSync(join(cwd, SRC), "// MARKER_RUN\n"); writeFileSync(join(repo, "run.txt"), "x"); writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError"] }] }] })); return { exitCode: 1, output: "" }; };
  expect([await retry(d), read(CONTRACT), seen]).toMatchObject([{ ok: false, error: `the tests changed files while running: run.txt, ${SRC}, ${TEST}` }, contract, BASE_SRC]);
});
it("runs the red check against HEAD when node_modules links a workspace package into the project (HU-5481)", async () => {
  put("package.json", VITEST); put("packages/p/index.js", BASE_SRC); git("add", "packages/p/index.js"); git("commit", "-qm", "pkg"); put("packages/p/index.js", "// MARKER_CODER_PKG\n"); mkdirSync(join(repo, "node_modules/@s"), { recursive: true }); symlinkSync("../../packages/p", join(repo, "node_modules/@s/p")); const [d, warn] = [deps("// MARKER_NEW\n"), vi.fn()]; let seen;
  d.runTestFiles = ({ args, cwd }) => { seen = read("node_modules/@s/p/index.js", cwd); writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), JSON.stringify({ testResults: [{ name: join(cwd, TEST), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError"] }] }] })); return { exitCode: 1, output: "" }; };
  expect([await retry(d, warn), seen, warn.mock.calls.flat(), read("packages/p/index.js")]).toMatchObject([{ ok: true, red: "verified" }, BASE_SRC, [], "// MARKER_CODER_PKG\n"]);
});
