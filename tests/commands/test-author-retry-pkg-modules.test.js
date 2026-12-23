// HU-5481: in the HEAD copy a workspace package's own (untracked) node_modules is mirrored: its dependencies resolve, a workspace one to the copy; any package installed in the project and kept as the original, a nested or transitive one too, that declares a workspace package, which it would import from the working tree, leaves the red check unverified; so does a workspace package other than the root that declares executables, which the original's .bin would run from the working tree.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/hu/step-gate.js", async () => (await import("../_helpers/legal-step-gate.js")).legalStepGate());
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

const [CARD_ID, TEST, CONTRACT, OLD_TEST] = ["HU-8", "packages/app/tests/app.test.js", ".karajan/harness/test-contract/HU-8.json", "// OLD\n"];
const card = { huId: CARD_ID, title: "t", section: `## Card ${CARD_ID}`, acceptanceTests: [{ type: "gherkin", content: "Then x" }] };
const RED = expect.objectContaining({ ok: true, red: "verified" });
let repo, extraDir, exitBefore;
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const link = (target, path) => { mkdirSync(join(repo, path, ".."), { recursive: true }); symlinkSync(target, join(repo, path)); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const contract = (path) => put(CONTRACT, JSON.stringify({ card: CARD_ID, files: [{ path, sha256: createHash("sha256").update(OLD_TEST).digest("hex") }], red: "verified" }));
const retry = async (see, { test = TEST, reported = test } = {}) => { // kj test --retry whose red run calls see(its cwd): [the result, what see returned, the warnings]; `reported` is the test as a runner in a subfolder names it
  let seen = null;
  const report = (cwd) => JSON.stringify({ testResults: [{ name: join(cwd, reported), status: "failed", message: "", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: red against HEAD"] }] }] });
  const runTestFiles = ({ args, cwd }) => {
    seen = see(cwd);
    writeFileSync(args.find((a) => a.startsWith("--outputFile=")).slice(13), report(cwd));
    return { exitCode: 1, output: "" };
  };
  const runTask = async () => { put(test, "// NEW\n"); return { ok: true, output: "done", exitCode: 0, provider: "agy" }; };
  const deps = { resolveCardContext: async () => card, assertAgentsAvailable: vi.fn(), resolveRagContext: async () => null, pinnedCommands: async () => ({}), runTestFiles, takeCard: vi.fn(), createAgent: () => ({ runTask }) };
  const config = { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } };
  const logger = createNoopLoggerWithContext();
  const result = await testAuthorCommand({ config, logger, flags: { card: CARD_ID, retry: true, taskFile: join(extraDir, "findings.md") }, deps });
  return [result, seen, logger.warn.mock.calls];
};
beforeEach(() => {
  exitBefore = process.exitCode;
  [repo, extraDir] = [mkdtempSync(join(tmpdir(), "kj-retry-pkgmod-")), mkdtempSync(join(tmpdir(), "kj-retry-pkgmod-ext-"))];
  git("init", "-q");
  put("package.json", JSON.stringify({ workspaces: ["packages/*"], devDependencies: { vitest: "^4" } }));
  put(".gitignore", "node_modules/\n.karajan/\n");
  put("packages/app/package.json", JSON.stringify({ name: "@acme/app" }));
  git("add", "-A");
  git("commit", "-qm", "init");
  put("packages/app/node_modules/own-dep/index.js", 'module.exports = "OWN_DEP";\n');
  put("node_modules/unreadable/package.json", "{"); // a dependency whose package.json cannot be read declares nothing
  link("../../packages/app", "node_modules/@acme/app");
  put(TEST, OLD_TEST);
  contract(TEST);
  put("src/coder.js", "// CODER\n"); // HU-6024: the coder's change, outside the tester's files, keeps the red check in the HEAD copy
  writeFileSync(join(extraDir, "findings.md"), "finding\n");
});
afterEach(() => { process.exitCode = exitBefore; rmSync(repo, { recursive: true, force: true }); rmSync(extraDir, { recursive: true, force: true }); });
describe("kj test --retry package node_modules in the HEAD copy (HU-5481)", () => {
  it("lets a workspace package in the copy resolve its own dependencies", async () => {
    const ownDep = (cwd) => createRequire(join(cwd, "node_modules/@acme/app/index.js"))("own-dep");
    expect(await retry(ownDep)).toEqual([RED, "OWN_DEP", []]);
  });
  it("resolves a workspace dependency in a package's own node_modules to the copy, also through links that loop", async () => {
    put("packages/core/index.js", 'module.exports = "HEAD_CORE";\n');
    git("add", "packages/core");
    git("commit", "-qm", "core");
    put("packages/core/index.js", 'module.exports = "CODER_CORE";\n');
    link("../../../core", "packages/app/node_modules/@acme/core");
    link("../../../app", "packages/core/node_modules/@acme/app");
    link("..", "node_modules/self");
    const core = (cwd) => createRequire(join(cwd, "packages/app/index.js"))("@acme/core");
    expect(await retry(core)).toEqual([RED, "HEAD_CORE", []]);
  });
  it("mirrors the node_modules of a subfolder package the tests run from, though it is no workspace of the root (HU-5689)", async () => {
    const test = "app/tests/app.test.js";
    put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
    put("app/package.json", JSON.stringify({ name: "standalone-app", devDependencies: { vitest: "^4" } }));
    put(test, OLD_TEST);
    git("add", "package.json", "app");
    git("commit", "-qm", "app");
    put("app/node_modules/app-dep/index.js", "//\n");
    contract(test);
    const installed = (cwd) => realpathSync(join(cwd, "node_modules/app-dep"));
    expect(await retry(installed, { test, reported: "tests/app.test.js" })).toEqual([RED, realpathSync(join(repo, "app/node_modules/app-dep")), []]);
  });
  const UNVERIFIED =(why) => [expect.objectContaining({ ok: true, red: "unverified" }), null, [[`The tests stay unverified: ${why} (HU-5481).`]]];
  const EXPOSING = [{ field: "bin", declares: { bin: { app: "cli.js" } } }, { field: "directories.bin", declares: { directories: { bin: "bin" } } }]; // a workspace package's executables reach a .bin, linked or as a shim, only if its manifest declares them
  it.each(EXPOSING)("leaves the retry unverified, running no test, when a workspace package declares $field", async ({ declares }) => {
    put("packages/app/package.json", JSON.stringify({ name: "@acme/app", ...declares }));
    expect(await retry(() => "ran")).toEqual(UNVERIFIED("a workspace package exposes executables"));
  });
  it("leaves the retry unverified, running no test, when a regular-file shim in node_modules/.bin runs a workspace package's executable", async () => {
    put("packages/app/package.json", JSON.stringify({ name: "@acme/app", bin: { app: "cli.js" } }));
    put("packages/app/cli.js", "//\n");
    put("node_modules/.bin/app", '#!/bin/sh\nexec node "$(dirname "$0")/../../packages/app/cli.js" "$@"\n'); // pnpm's shim is a script, not a link
    expect(await retry(() => "ran")).toEqual(UNVERIFIED("a workspace package exposes executables"));
  });
  it("runs the red check when only the project root declares executables", async () => {
    put("package.json", JSON.stringify({ workspaces: ["packages/*"], devDependencies: { vitest: "^4" }, bin: { root: "cli.js" } }));
    expect(await retry(() => "ran")).toEqual([RED, "ran", []]);
  });
  const DECLARING = [["node_modules/ext/node_modules/inner", "dependencies"], ["node_modules/.pnpm/@x+ext@1.0.0/node_modules/@x/ext", "optionalDependencies"], ["node_modules/.pnpm/node_modules/ext", "dependencies"], ["packages/app/node_modules/ext/node_modules/@x/inner", "peerDependencies"], ["node_modules/ext", "dependencies", "app-alias"]]; // a package kept as the original that a dependency loads, nested in its node_modules or only in pnpm's store or its hoisted node_modules, and where it declares a workspace package: by its name, or by the name of an installed link to it
  it.each(DECLARING)("leaves the retry unverified, running no test, when the transitive dependency %s declares a workspace package in its %s", async (dir, field, name = "@acme/app") => {
    link("../packages/app", "node_modules/app-alias");
    put(`${dir}/package.json`, JSON.stringify({ [field]: { [name]: "^1" } }));
    expect(await retry(() => "ran")).toEqual(UNVERIFIED("a dependency imports a workspace package from the working tree"));
  });
});
