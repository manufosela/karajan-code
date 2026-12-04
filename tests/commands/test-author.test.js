// HU-5329: kj test --card has the tester (never the coder) write the card's failing tests; kj records only what it wrote.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";

let repo, logger;
const TEST = "import { it } from 'vitest';\n";
const card = { huId: "HU-7", title: "slugify", section: "## Card HU-7", acceptanceTests: [{ type: "gherkin", content: "Then kebab" }] };
const config = () => ({ projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy", model: "gemini-3-pro" } } });
const put = (path, text) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
const agentDoing = (act, provider) => ({ runTask: vi.fn(async () => { act(); return { ok: true, output: "done", exitCode: 0, provider }; }) });
const writer = (files, provider) => agentDoing(() => Object.entries(files).forEach(([p, t]) => put(p, t)), provider);
const MANIFEST = () => join(repo, ".karajan/harness/test-contract/HU-7.json");
const deps = (agent, cardValue = card) => ({ resolveCardContext: vi.fn(async () => cardValue), assertAgentsAvailable: vi.fn(),
  createAgent: vi.fn(() => agent), resolveRagContext: vi.fn(async () => null) });
const run = (d, cfg = config()) => testAuthorCommand({ config: cfg, logger, flags: { card: "HU-7" }, deps: d });
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
const commit = () => { git("add", "-A"); git("commit", "-qm", "c"); };

beforeEach(() => {
  [repo, logger] = [mkdtempSync(join(tmpdir(), "kj-test-author-")), createNoopLoggerWithContext()];
  git("init", "-q"); put("src/a.js", "a\n"); put("src/b.js", "b\n"); put(".gitignore", ".karajan/\n"); commit();
});
afterEach(() => { process.exitCode = undefined; rmSync(repo, { recursive: true, force: true }); });

describe("kj test --card", () => {
  it("has Solomon's agent write the tests and records them unverified", async () => {
    const r = await run(deps(writer({ "tests/slugify.test.js": TEST })));
    const tester = { provider: "agy", model: "gemini-3-pro", source: "solomon" };
    const files = [{ path: "tests/slugify.test.js", sha256: createHash("sha256").update(TEST).digest("hex") }];
    expect(r).toEqual({ ok: true, card: "HU-7", tester, ranBy: "agy", files, red: "unverified", at: expect.any(String) });
    expect(JSON.parse(readFileSync(MANIFEST(), "utf8"))).toEqual({ card: "HU-7", tester, ranBy: "agy", files, red: "unverified", at: expect.any(String) });
    expect(logger.info.mock.calls.flat().join("\n")).toContain("not yet checked that they fail: run them before kj code");
  });
  it("refuses a card without criteria, a tester equal to the coder, or a dirty tree, before running any agent", async () => {
    const [d, e] = [deps(writer({}), { ...card, acceptanceTests: null }), deps(writer({}))];
    expect((await run(d)).error).toMatch(/the card has no acceptance criteria: write them first/);
    expect((await run(e, { ...config(), roles: { coder: { provider: "claude" } } })).error).toMatch(/coder's agent: set roles\.tester/);
    expect([d, e].flatMap((f) => f.createAgent.mock.calls)).toEqual([]);
    const dirtyRun = async () => { const f = deps(writer({ "tests/x.test.js": TEST })); return [(await run(f)).error, process.exitCode, f.createAgent.mock.calls]; };
    const REFUSED = ["kj test needs a clean tree: commit or set aside your changes first", 1, []];
    put(MANIFEST().slice(repo.length + 1), "{}\n"); put("src/b.js", "wip\n"); expect(await dirtyRun()).toEqual(REFUSED); // unstaged
    git("add", "src/b.js"); expect(await dirtyRun()).toEqual(REFUSED); // staged
    commit(); put("tests/wip.test.js", TEST); expect(await dirtyRun()).toEqual(REFUSED); // untracked
    expect(readFileSync(MANIFEST(), "utf8")).toBe("{}\n"); // a refusal before the tester runs keeps the old manifest
  });
  it("runs the tester once with no fallback, fails when it fails or ran as the coder; records who actually ran", async () => {
    const d = deps({ runTask: vi.fn(async () => ({ ok: false, exitCode: 2, provider: "agy" })) });
    put(MANIFEST().slice(repo.length + 1), "{}\n"); expect((await run(d)).error).toMatch(/the tester failed \(exit 2\)/); // and removed the old manifest
    expect([process.exitCode, existsSync(MANIFEST()), d.createAgent.mock.calls.map((c) => c[0])]).toEqual([1, false, ["agy"]]);
    expect((await run(deps(writer({}, "claude")))).error).toMatch(/coder's agent \(claude\) wrote the tests/);
    expect(await run(deps(writer({ "tests/b.test.js": TEST }, "codex")))).toMatchObject({ ok: true, ranBy: "codex", tester: { provider: "agy" } });
  });
  it("leaves no contract the tester forged before failing, by a refusal or by throwing", async () => {
    const forge = () => put(MANIFEST().slice(repo.length + 1), "{}\n");
    expect([(await run(deps(agentDoing(forge, "claude")))).ok, existsSync(MANIFEST())]).toEqual([false, false]);
    await expect(run(deps(agentDoing(() => { forge(); throw new Error("boom"); })))).rejects.toThrow("boom"); expect(existsSync(MANIFEST())).toBe(false);
    const unreadable = () => { forge(); mkdirSync(join(repo, "tests")); symlinkSync("../src", join(repo, "tests/dir.test.js")); }; // hashing it throws after the tester ran
    await expect(run(deps(agentDoing(unreadable)))).rejects.toThrow(/EISDIR/); expect(existsSync(MANIFEST())).toBe(false);
  });
  it("fails naming every non-test path added, modified or deleted (even committed), or every deleted test; records nothing", async () => {
    put("tests/old.test.js", TEST); put("tests/kept.test.js", TEST); commit();
    const mv = (from, to) => renameSync(join(repo, from), join(repo, to));
    const touch = () => { mv("src/a.js", "src/moved.js"); put("src/b.js", "x\n"); put("README.md", "x\n"); put("tests/t.test.js", TEST); commit(); };
    expect((await run(deps(agentDoing(touch)))).error).toBe("the tester touched non-test files, nothing recorded: README.md, src/a.js, src/b.js, src/moved.js");
    const drop = () => { rmSync(join(repo, "tests/old.test.js")); mv("tests/kept.test.js", "tests/new.test.js"); }; git("reset", "-q", "--hard", "HEAD~1");
    expect((await run(deps(agentDoing(drop)))).error).toBe("the tester deleted test files, nothing recorded: tests/kept.test.js, tests/old.test.js");
    expect(existsSync(MANIFEST())).toBe(false);
  });
  it("credits the test files added or modified; a test left as it was is not credited and none fails", async () => {
    put("tests/old.test.js", TEST); put("tests/edited.test.js", TEST); commit();
    expect((await run(deps(writer({ "tests/old.test.js": TEST })))).error).toBe("the tester wrote no test, nothing recorded");
    const paths = ["tests/edited.test.js", "pkg/__tests__/a.js", "test_x.py", "src/a.spec.ts", "go/a_test.go"];
    const { files } = await run(deps(writer({ "tests/old.test.js": TEST, ...Object.fromEntries(paths.map((p) => [p, `${TEST}// new\n`])) })));
    expect(files.map((f) => f.path).toSorted()).toEqual(paths.toSorted());
  });
});
