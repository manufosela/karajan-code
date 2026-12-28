// HU-5466 / HU-5481: kj test --retry refuses tests changed since kj recorded them, records the hash of each file as it is on disk, and its red check runs on the commit the tester started from, resolving workspace packages in that copy and never changing the coder's tree or its copy.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  repo = mkdtempSync(join(tmpdir(), "kj-test-retry-contract-")); put(TEST, HEAD_TEST); put(SRC, BASE_SRC); put(".gitignore", "node_modules/\n.karajan/\n"); git("init", "-q"); git("add", "-A"); git("commit", "-qm", "init"); git("checkout", "-qb", "work");
  put(TEST, OLD_TEST); put(SRC, "// MARKER_CODER_SRC\n"); put(".karajan/findings.md", "MARKER_FINDING\n"); put(CONTRACT, JSON.stringify({ card: "HU-7", files: [{ path: TEST, sha256: sha(OLD_TEST) }] }));
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); });
it("passes drifted contract tests with their diff from the recorded copy to the tester on retry, and records the updated contract and copy", async () => {
  put(`.karajan/harness/test-contract/HU-7/${sha(OLD_TEST)}`, OLD_TEST);
  put(TEST, "// MARKER_CODER\n");
  const prompts = [];
  const d = deps("// MARKER_NEW\n");
  d.createAgent = vi.fn(() => ({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); put(TEST, "// MARKER_NEW\n"); return { ok: true, provider: "agy" }; }) }));
  const result = await retry(d);
  expect(result).toMatchObject({ ok: true, files: [{ path: TEST, sha256: sha("// MARKER_NEW\n") }] });
  expect(d.takeCard).toHaveBeenCalledTimes(1);
  expect(d.createAgent).toHaveBeenCalledTimes(1);
  expect(prompts[0]).toContain(TEST);
  expect(prompts[0]).toMatch(/^-.*MARKER_OLD/m);
  expect(prompts[0]).toMatch(/^\+.*MARKER_CODER/m);
  expect(prompts[0].indexOf(TEST)).toBeLessThan(prompts[0].indexOf("MARKER_FINDING"));
  expect(read(`.karajan/harness/test-contract/HU-7/${sha("// MARKER_NEW\n")}`)).toBe("// MARKER_NEW\n");
  expect(existsSync(join(repo, ".karajan/harness/test-contract/HU-7", sha(OLD_TEST)))).toBe(false);
  expect(readdirSync(join(repo, ".karajan/harness/test-contract/HU-7"))).toEqual([sha("// MARKER_NEW\n")]);
  expect(JSON.parse(read(CONTRACT)).files).toEqual([{ path: TEST, sha256: sha("// MARKER_NEW\n") }]);
});
it("still refuses kj test --retry before running the tester when a retired test came back on disk", async () => {
  const retired = "tests/retired.test.js";
  put(CONTRACT, JSON.stringify({ card: "HU-7", files: [{ path: TEST, sha256: sha(OLD_TEST) }], retired: [retired] }, null, 2));
  put(retired, "// MARKER_RETIRED_BACK\n");
  const [contract, d] = [JSON.parse(read(CONTRACT)), deps("// MARKER_NEW\n")];
  expect([await retry(d), d.takeCard.mock.calls.length, d.createAgent.mock.calls.length, JSON.parse(read(CONTRACT))]).toMatchObject([{ ok: false, error: expect.stringContaining(retired) }, 0, 0, contract]);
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
