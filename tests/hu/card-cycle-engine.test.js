// HU-5923 (ADR 0090): card-cycle engine helpers (treeSnapshot, changedSince, staging, contracts, weakened assertions,
// start events, cycle-wide loop detection, dead-child anomaly stop) and TEST_FILE.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { appendCardEvent, followCardEvents, readCardEvents } from "../../src/hu/card-events.js";
import {
  CYCLE_COMMANDS, changedSince, contractPaths, cycleHop, fewerAssertions, launchStep, leftUnchanged, stageByName, stepOrAnomaly, treeMark, treeSnapshot,
} from "../../src/hu/card-cycle.js";
import { TEST_FILE } from "../../src/review/diff-facts.js";

let dir;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const put = (rel, body) => { fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
const initRepo = () => {
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("src/a.js", "export const MARKER_BASE = 1;\n");
  put("tests/a.test.js", "expect(1).toBe(1); expect(2).toBe(2);\n");
  put("tests/contract.test.js", "expect(1).toBe(1); expect(2).toBe(2);\n");
  git("add", "-A");
  git("commit", "-qm", "base");
};

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-card-cycle-engine-"))); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("cycle tree helpers, commands, TEST_FILE and stepOrAnomaly", () => {
  it("matches test paths with TEST_FILE and tracks tree changes, literal staging, contracts and weakened assertions", () => {
    initRepo();
    put(".karajan/harness/test-contract/HU-1.json", JSON.stringify({ card: "HU-1", files: [{ path: "tests/contract.test.js", sha256: sha("expect(1).toBe(1); expect(2).toBe(2);\n") }] }));
    const before = treeSnapshot(dir);
    put("src/a.js", "export const MARKER_BASE = 2;\n");
    put("notes/untouched.txt", "MARKER_BYSTANDER\n");
    put("tests/a.test.js", "expect(1).toBe(1);\n");
    put("tests/contract.test.js", "expect(1).toBe(1);\n");
    put("tests/new.test.js", "");
    const changed = changedSince(dir, before);
    stageByName(dir, ["src/a.js"]);
    const staged = git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean);
    expect(TEST_FILE.test("tests/a.test.js")).toBe(true);
    expect(TEST_FILE.test("src/foo.spec.ts")).toBe(true);
    expect(TEST_FILE.test("src/a.js")).toBe(false);
    expect(changed).toEqual(["notes/untouched.txt", "src/a.js", "tests/a.test.js", "tests/contract.test.js", "tests/new.test.js"]);
    expect(staged).toEqual(["src/a.js"]);
    expect(contractPaths(dir, "HU-1")).toEqual(["tests/contract.test.js"]);
    expect(contractPaths(dir, "HU-999")).toEqual([]);
    expect(fewerAssertions(dir, ["tests/a.test.js", "tests/contract.test.js", "tests/new.test.js"], "HU-1")).toEqual(["tests/a.test.js"]);
  });

  it("sees file mode changes on an already-modified file and symbolic link target changes in changedSince", () => {
    initRepo();
    put("src/a.js", "export const MARKER_BASE = 2;\n");
    put("src/t1.js", "export const MARKER_TARGET_BODY = 1;\n");
    put("src/t2.js", "export const MARKER_TARGET_BODY = 1;\n");
    fs.symlinkSync("t1.js", path.join(dir, "src/link.js"));
    const beforeMode = treeSnapshot(dir);
    fs.chmodSync(path.join(dir, "src/a.js"), 0o755);
    const afterMode = changedSince(dir, beforeMode);

    const beforeLink = treeSnapshot(dir);
    fs.unlinkSync(path.join(dir, "src/link.js"));
    fs.symlinkSync("t2.js", path.join(dir, "src/link.js"));
    const afterLink = changedSince(dir, beforeLink);

    expect(afterMode).toEqual(["src/a.js"]);
    expect(afterLink).toEqual(["src/link.js"]);
  });

  it.skipIf(process.platform === "win32")("does not block when a tracked file is replaced by a named pipe, and changedSince names it", () => {
    initRepo();
    const before = treeSnapshot(dir);
    const target = path.join(dir, "src/a.js");
    fs.unlinkSync(target);
    execFileSync("mkfifo", [target]);
    const modUrl = new URL("../../src/hu/card-cycle.js", import.meta.url).href;
    const probe = `import { treeSnapshot, changedSince } from ${JSON.stringify(modUrl)};
      const [root, raw] = process.argv.slice(1);
      const snap = treeSnapshot(root);
      const changed = changedSince(root, new Map(JSON.parse(raw)));
      process.stdout.write(JSON.stringify({ hasPipe: snap.has("src/a.js"), changed }));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", probe, dir, JSON.stringify([...before])], {
      env: isolatedGitEnv(), encoding: "utf8", timeout: 2000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ hasPipe: true, changed: ["src/a.js"] });
  });

  it("builds cycle commands without task or position files, runs kj commit via launchStep, and records throws in stepOrAnomaly", async () => {
    const cmds = Object.values(CYCLE_COMMANDS).map((fn) => fn("HU-1"));
    const commitRes = launchStep({ args: ["kj", "commit", "--card", "HU-1", "--cycle", "--MARKER_UNKNOWN_OPT"], cwd: dir });
    let caught = null;
    try {
      await stepOrAnomaly({ projectDir: dir, cardId: "HU-1", hop: { command: "kj code --card HU-1 --brief --cycle", agent: "claude", model: "claude-sonnet-4-6" }, run: async () => { throw new Error("MARKER_STEP_THROW"); } });
    } catch (err) { caught = err; }
    const events = readCardEvents(dir, "HU-1");
    expect(cmds).toContain("kj test --card HU-1 --cycle");
    expect(cmds).toContain("kj code --card HU-1 --brief --retry --cycle");
    expect(cmds).toContain("kj commit --card HU-1 --cycle");
    expect(cmds.every((c) => !c.includes("--task-file") && !c.includes("--position"))).toBe(true);
    expect(commitRes).toMatchObject({ ok: true, signal: null });
    expect(commitRes.exitCode).toBeGreaterThan(0);
    expect(caught?.message).toBe("MARKER_STEP_THROW");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ start: true, command: "kj code --card HU-1 --brief --cycle", agent: "claude", model: "claude-sonnet-4-6" });
    expect(events[1]).toMatchObject({ outcome: "failed", stop: "anomaly", reason: "MARKER_STEP_THROW" });
  });

  it("writes a start event before a chain's first step works (empty or after stop), and none on a later step of the same chain", async () => {
    let duringFirst = null;
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-S1",
      hop: { command: "kj test --card HU-S1 --cycle", agent: "gemini", model: "gemini-3-pro" },
      run: async () => { duringFirst = readCardEvents(dir, "HU-S1"); return "MARKER_FIRST_OK"; },
    });
    appendCardEvent(dir, "HU-S1", { command: "kj test --card HU-S1 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written", next: "kj code --card HU-S1 --brief --cycle" });

    let duringSecond = null;
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-S1",
      hop: { command: "kj code --card HU-S1 --brief --cycle", agent: "claude", model: "claude-sonnet-4-6" },
      run: async () => { duringSecond = readCardEvents(dir, "HU-S1"); return "MARKER_SECOND_OK"; },
    });
    appendCardEvent(dir, "HU-S1", { command: "kj code --card HU-S1 --brief --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_CHAIN_END" });

    let duringNewChain = null;
    await stepOrAnomaly({
      projectDir: dir, cardId: "HU-S1",
      hop: { command: "kj code --card HU-S1 --brief --retry --cycle", agent: "claude", model: "claude-sonnet-4-6" },
      run: async () => { duringNewChain = readCardEvents(dir, "HU-S1"); return "MARKER_NEW_CHAIN_OK"; },
    });

    expect(duringFirst).toHaveLength(1);
    expect(duringFirst[0]).toMatchObject({ start: true, command: "kj test --card HU-S1 --cycle", agent: "gemini", model: "gemini-3-pro" });
    expect(duringSecond).toHaveLength(2);
    expect(duringSecond.filter((e) => e.start)).toHaveLength(1);
    expect(duringNewChain).toHaveLength(4);
    expect(duringNewChain[3]).toMatchObject({ start: true, command: "kj code --card HU-S1 --brief --retry --cycle", agent: "claude", model: "claude-sonnet-4-6" });
  });
});

describe("cycleHop anomaly when a launched step dies before writing its event", () => {
  it("appends an anomaly stop naming the command and exit code on a non-zero exit without a new event so --follow ends", async () => {
    initRepo();
    const printed = [];
    const following = followCardEvents({ projectDir: dir, cardId: "HU-1", print: (l) => printed.push(l), pollMs: 5 });
    await cycleHop({
      projectDir: dir, cardId: "HU-1",
      hop: { command: "kj test --card HU-1 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified" },
      next: "code", launch: async () => ({ ok: true, exitCode: 2 }),
    });
    const events = readCardEvents(dir, "HU-1");
    if (!events.at(-1)?.stop) appendCardEvent(dir, "HU-1", { stop: "anomaly", reason: "MARKER_UNBLOCK_FOLLOW" });
    const stopped = await following;
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ stop: "anomaly" });
    expect(events[1].reason).toContain("kj code --card HU-1 --brief --cycle");
    expect(events[1].reason).toContain("2");
    expect(stopped.stop).toBe("anomaly");
    expect(stopped.reason).not.toContain("MARKER_UNBLOCK_FOLLOW");
    expect(printed.join("\n")).toContain("anomaly:");
  });

  it("appends an anomaly stop naming the command and signal when a launched step is killed by a signal without a new event", async () => {
    initRepo();
    await cycleHop({
      projectDir: dir, cardId: "HU-2",
      hop: { command: "kj test --card HU-2 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified" },
      next: "code", launch: async () => ({ ok: true, exitCode: null, signal: "SIGTERM" }),
    });
    const events = readCardEvents(dir, "HU-2");
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ stop: "anomaly" });
    expect(events[1].reason).toContain("kj code --card HU-2 --brief --cycle");
    expect(events[1].reason).toContain("SIGTERM");
  });

  it("adds nothing when the launched step already wrote its own stop or its own hop before exiting non-zero", async () => {
    initRepo();
    await cycleHop({
      projectDir: dir, cardId: "HU-3",
      hop: { command: "kj test --card HU-3 --cycle", agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified" },
      next: "code",
      launch: async () => {
        appendCardEvent(dir, "HU-3", { command: "kj code --card HU-3 --brief --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_CHILD_STOP" });
        return { ok: true, exitCode: 1 };
      },
    });
    await cycleHop({
      projectDir: dir, cardId: "HU-4",
      hop: { command: "kj code --card HU-4 --brief --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed" },
      next: "review",
      launch: async () => {
        appendCardEvent(dir, "HU-4", { command: "kj review --staged --cycle", outcome: "rejected", next: "kj code --card HU-4 --brief --retry --cycle" });
        return { ok: true, exitCode: 1 };
      },
    });
    const eventsStop = readCardEvents(dir, "HU-3");
    const eventsHop = readCardEvents(dir, "HU-4");
    expect(eventsStop).toHaveLength(2);
    expect(eventsStop.filter((e) => e.stop)).toHaveLength(1);
    expect(eventsStop[1].reason).toBe("MARKER_CHILD_STOP");
    expect(eventsHop).toHaveLength(2);
    expect(eventsHop.every((e) => !e.stop)).toBe(true);
  });

  it("stops as an anomaly naming the command when a launched kj step exits 0 without writing an event (commit too), while seams without exitCode add nothing", async () => {
    initRepo();
    const hop = (id) => ({ command: `kj test --card ${id} --cycle`, agent: "gemini", model: "gemini-3-pro", outcome: "tests written, red verified" });
    const resZero = await cycleHop({ projectDir: dir, cardId: "HU-Z1", hop: hop("HU-Z1"), next: "code", launch: async () => ({ ok: true, exitCode: 0, signal: null }) });
    const resCommit = await cycleHop({ projectDir: dir, cardId: "HU-Z2", hop: { command: "kj review --staged --cycle", agent: "codex", model: "gpt-5.3-codex", outcome: "approved" }, next: "commit", launch: async () => ({ ok: true, exitCode: 0, signal: null }) });
    const resSeam = await cycleHop({ projectDir: dir, cardId: "HU-Z3", hop: hop("HU-Z3"), next: "code", launch: async () => ({ ok: true }) });
    const [evZero, evCommit, evSeam] = [readCardEvents(dir, "HU-Z1"), readCardEvents(dir, "HU-Z2"), readCardEvents(dir, "HU-Z3")];
    expect(resZero).toMatchObject({ next: "kj code --card HU-Z1 --brief --cycle", stop: "anomaly" });
    expect(evZero).toHaveLength(2);
    expect(evZero[1]).toMatchObject({ stop: "anomaly" });
    expect(evZero[1].reason).toContain("kj code --card HU-Z1 --brief --cycle");
    expect(resCommit).toMatchObject({ next: "kj commit --card HU-Z2 --cycle", stop: "anomaly" });
    expect(evCommit).toHaveLength(2);
    expect(evCommit[0].next).toBe("kj commit --card HU-Z2 --cycle");
    expect(evCommit[0].stop).toBeUndefined();
    expect(evCommit[1]).toMatchObject({ stop: "anomaly" });
    expect(evCommit[1].reason).toContain("kj commit --card HU-Z2 --cycle");
    expect(resSeam).toEqual({ next: "kj code --card HU-Z3 --brief --cycle" });
    expect(evSeam).toHaveLength(1);
    expect(evSeam[0].stop).toBeUndefined();
  });
});

describe("cycleHop cycle-wide same-state loop detection", () => {
  it("stops as an anomaly at the third hop when two commands alternate leaving the tree and index unchanged", async () => {
    initRepo();
    const [l1, l2, l3] = [vi.fn(async () => ({ ok: true })), vi.fn(async () => ({ ok: true })), vi.fn(async () => ({ ok: true }))];
    const hopA = { command: "kj code --card HU-L1 --brief --retry --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed" };
    const hopB = { command: "kj review --staged --cycle", agent: "codex", model: "gpt-5.3-codex", outcome: "rejected" };
    const r1 = await cycleHop({ projectDir: dir, cardId: "HU-L1", hop: hopA, next: "review", launch: l1 });
    const r2 = await cycleHop({ projectDir: dir, cardId: "HU-L1", hop: hopB, next: "code_retry", launch: l2 });
    const r3 = await cycleHop({ projectDir: dir, cardId: "HU-L1", hop: hopA, next: "review", launch: l3 });
    const events = readCardEvents(dir, "HU-L1");
    expect(r1.stop).toBeUndefined();
    expect(l1).toHaveBeenCalledTimes(1);
    expect(r2.stop).toBeUndefined();
    expect(l2).toHaveBeenCalledTimes(1);
    expect(r3).toMatchObject({ next: null, stop: "anomaly" });
    expect(l3).not.toHaveBeenCalled();
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({ command: hopA.command, stop: "anomaly", next: null });
    expect(events[2].reason).toMatch(/same state|unchanged|twice/i);
  });

  it("does not count the same command and fingerprint from an earlier stopped chain", async () => {
    initRepo();
    const [l1, l2] = [vi.fn(async () => ({ ok: true })), vi.fn(async () => ({ ok: true }))];
    const hopA = { command: "kj code --card HU-L2 --brief --retry --cycle", agent: "claude", model: "claude-sonnet-4-6", outcome: "1 file(s) changed" };
    await cycleHop({ projectDir: dir, cardId: "HU-L2", hop: hopA, next: "review", launch: l1 });
    appendCardEvent(dir, "HU-L2", { command: "kj review --staged --cycle", outcome: "failed", stop: "anomaly", reason: "MARKER_PREV_CHAIN_STOP" });
    const afterStop = await cycleHop({ projectDir: dir, cardId: "HU-L2", hop: hopA, next: "review", launch: l2 });
    const events = readCardEvents(dir, "HU-L2");
    expect(afterStop.stop).toBeUndefined();
    expect(afterStop.next).toBe("kj review --staged --cycle");
    expect(l2).toHaveBeenCalledTimes(1);
    expect(events.at(-1).stop).toBeUndefined();
    expect(events.at(-1).next).toBe("kj review --staged --cycle");
  });
});

describe("fewerAssertions assertion forms, parsing, subfolders, large HEAD files and git read errors", () => {
  it("counts assert.strictEqual, assert.equal, expect.soft, assert, expect and assertThing once each outside the contract", () => {
    initRepo();
    const forms = [
      ["strict", "assert.strictEqual(1, 1);"],
      ["equal", "assert.equal(1, 1);"],
      ["soft", "expect.soft(1).toBe(1);"],
      ["plain", "assert(1);"],
      ["exp", "expect(1).toBe(1);"],
      ["thing", "assertThing(1);"],
    ];
    const dropped = forms.map(([k]) => `tests/drop-${k}.test.js`);
    const swapped = forms.map(([k]) => `tests/swap-${k}.test.js`);
    for (const [k, call] of forms) {
      put(`tests/drop-${k}.test.js`, `${call}\n${call}\n`);
      put(`tests/swap-${k}.test.js`, `${call}\n`);
    }
    put("tests/contract.test.js", `${forms[0][1]}\n${forms[0][1]}\n`);
    git("add", "-A");
    git("commit", "-qm", "seed assertion forms");
    put(".karajan/harness/test-contract/HU-1.json", JSON.stringify({ card: "HU-1", files: [{ path: "tests/contract.test.js", sha256: sha(`${forms[0][1]}\n${forms[0][1]}\n`) }] }));
    for (const [i, [k, call]] of forms.entries()) {
      put(`tests/drop-${k}.test.js`, `${call}\n`);
      put(`tests/swap-${k}.test.js`, `${forms[(i + 1) % forms.length][1]}\n`);
    }
    put("tests/contract.test.js", `${forms[0][1]}\n`);
    expect(fewerAssertions(dir, [...dropped, ...swapped, "tests/contract.test.js"], "HU-1")).toEqual(dropped);
  });

  it("names a >1 MiB HEAD test that loses assertions, ignores a new test not at HEAD, and throws when git cannot read a tracked HEAD blob", () => {
    initRepo();
    put("tests/large.test.js", `// ${"a".repeat(1024 * 1024 + 4096)}\nexpect(1).toBe(1); expect(2).toBe(2);\n`);
    put("tests/missing-blob.test.js", "// MARKER_MISSING_BLOB\nexpect(1).toBe(1);\n");
    git("add", "-A");
    git("commit", "-qm", "seed large and tracked tests");
    put("tests/large.test.js", "// MARKER_LARGE_WEAKENED\n");
    put("tests/brand-new.test.js", "// MARKER_NEW_TEST\n");
    const weakened = fewerAssertions(dir, ["tests/large.test.js", "tests/brand-new.test.js"], "HU-1");

    const oid = git("rev-parse", "HEAD:tests/missing-blob.test.js").trim();
    const blob = path.join(dir, ".git", "objects", oid.slice(0, 2), oid.slice(2));
    fs.chmodSync(blob, 0o600);
    fs.unlinkSync(blob);
    put("tests/missing-blob.test.js", "// MARKER_BLOB_GONE\n");

    expect(weakened).toEqual(["tests/large.test.js"]);
    expect(() => fewerAssertions(dir, ["tests/missing-blob.test.js"], "HU-1")).toThrow();
  });

  it("names assertions hidden in comments, strings, templates or unparseable JS, ignores comments at HEAD, and parses TypeScript tests the same way", () => {
    initRepo();
    const live = "const actual = 1, expected = 1;\nexpect(actual).toBe(expected);\n";
    const tsLive = "interface Pair { actual: number; expected: number }\nconst pair: Pair = { actual: 1, expected: 1 };\nconst check = (actual: number, expected: number): void => { expect(actual).toBe(expected); };\ncheck(pair.actual as number, pair.expected);\n";
    const tsHeadComment = "type Pair = { actual: number; expected: number };\n// expect(actual).toBe(expected);\nconst check = (p: Pair): void => { expect(p.actual).toBe(p.expected); };\ncheck({ actual: 1, expected: 1 });\n";
    const files = [
      "tests/line-comment.test.js",
      "tests/block-comment.test.js",
      "tests/string-lit.test.js",
      "tests/template-lit.test.js",
      "tests/head-comment.test.js",
      "tests/ts-commented.test.ts",
      "tests/ts-head-comment.test.ts",
      "tests/unparseable.test.js",
    ];
    for (const f of ["tests/line-comment.test.js", "tests/block-comment.test.js", "tests/string-lit.test.js", "tests/template-lit.test.js", "tests/unparseable.test.js"]) put(f, live);
    put("tests/head-comment.test.js", `// expect(actual).toBe(expected);\n/* expect(actual).toBe(expected); */\n${live}`);
    put("tests/ts-commented.test.ts", tsLive);
    put("tests/ts-head-comment.test.ts", tsHeadComment);
    git("add", "-A");
    git("commit", "-qm", "seed comment, literal, ts and syntax cases");

    put("tests/line-comment.test.js", "const actual = 1, expected = 1;\n// expect(actual).toBe(expected);\n");
    put("tests/block-comment.test.js", "const actual = 1, expected = 1;\n/* expect(actual).toBe(expected); */\n");
    put("tests/string-lit.test.js", "const actual = 1, expected = 1;\nconst s = \"expect(actual).toBe(expected);\";\n");
    put("tests/template-lit.test.js", "const actual = 1, expected = 1;\nconst t = `expect(actual).toBe(expected);`;\n");
    put("tests/head-comment.test.js", live);
    put("tests/ts-commented.test.ts", "interface Pair { actual: number; expected: number }\nconst pair: Pair = { actual: 1, expected: 1 };\nconst check = (actual: number, expected: number): void => { /* expect(actual).toBe(expected); */ };\ncheck(pair.actual as number, pair.expected);\n");
    put("tests/ts-head-comment.test.ts", "type Pair = { actual: number; expected: number };\nconst check = (p: Pair): void => { expect(p.actual).toBe(p.expected); };\ncheck({ actual: 1, expected: 1 });\n");
    put("tests/unparseable.test.js", "const actual = 1, expected = 1;\nfunction broken( { expect(actual).toBe(expected);\n");

    expect(fewerAssertions(dir, files, "HU-1")).toEqual([
      "tests/line-comment.test.js",
      "tests/block-comment.test.js",
      "tests/string-lit.test.js",
      "tests/template-lit.test.js",
      "tests/ts-commented.test.ts",
      "tests/unparseable.test.js",
    ]);
  });

  it("works in a project that is a subfolder of the repository", () => {
    initRepo();
    put("tests/same-name.test.js", "expect(1).toBe(1); expect(2).toBe(2);\n");
    put("packages/subapp/tests/same-name.test.js", "expect(1).toBe(1);\n");
    put("packages/subapp/tests/sub-only.test.js", "expect(1).toBe(1);\n");
    put("packages/subapp/tests/contract.test.js", "expect(1).toBe(1);\n");
    git("add", "-A");
    git("commit", "-qm", "seed subfolder project");

    put("packages/subapp/.karajan/harness/test-contract/HU-SUB.json", JSON.stringify({
      card: "HU-SUB", files: [{ path: "tests/contract.test.js", sha256: sha("expect(1).toBe(1);\n") }],
    }));
    put("packages/subapp/tests/same-name.test.js", "expect(1).toBe(1); // MARKER_SUB_KEPT\n");
    put("packages/subapp/tests/sub-only.test.js", "// MARKER_SUB_DROPPED\n");
    put("packages/subapp/tests/contract.test.js", "// MARKER_SUB_CONTRACT\n");
    put("packages/subapp/tests/new.test.js", "// MARKER_SUB_NEW\n");

    const sub = path.join(dir, "packages/subapp");
    expect(fewerAssertions(sub, ["tests/sub-only.test.js", "tests/same-name.test.js", "tests/contract.test.js", "tests/new.test.js"], "HU-SUB")).toEqual(["tests/sub-only.test.js"]);
  });

  it("treeMark and leftUnchanged compare tree and HEAD, handle unborn repos, and return null/false outside git", () => {
    expect(treeMark(dir)).toBeNull();
    expect(leftUnchanged(dir, null)).toBe(false);
    expect(leftUnchanged(dir, { head: null, files: new Map() })).toBe(false);

    git("init", "-q", "-b", "main");
    const unborn = treeMark(dir);
    expect(unborn).toEqual({ head: null, files: expect.any(Map) });
    expect(leftUnchanged(dir, unborn)).toBe(true);
    put("src/unborn.js", "export const MARKER_UNBORN = 1;\n");
    expect(leftUnchanged(dir, unborn)).toBe(false);

    initRepo();
    const clean = treeMark(dir);
    expect(clean?.head).toMatch(/^[0-9a-f]{40}$/);
    put(".karajan/scratch.txt", "MARKER_KJ_ONLY\n");
    expect(leftUnchanged(dir, clean)).toBe(true);
    put("src/a.js", "export const MARKER_BASE = 2;\n");
    expect(leftUnchanged(dir, clean)).toBe(false);
    git("add", "src/a.js");
    git("commit", "-qm", "move head");
    expect(leftUnchanged(dir, clean)).toBe(false);
  });

  it("sees a second edit inside an already-dirty submodule in leftUnchanged and changedSince", () => {
    const origin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-sub-origin-"));
    try {
      const subGit = (...args) => execFileSync("git", ["-C", origin, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });
      subGit("init", "-q", "-b", "main");
      fs.writeFileSync(path.join(origin, "a.js"), "export const MARKER_SUB_A = 1;\n");
      fs.writeFileSync(path.join(origin, "b.js"), "export const MARKER_SUB_B = 1;\n");
      subGit("add", "-A");
      subGit("commit", "-qm", "sub base");
      initRepo();
      git("-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "sub");
      git("commit", "-qm", "add sub");
      put("sub/a.js", "export const MARKER_SUB_A = 2;\n");
      const mark = treeMark(dir);
      expect(leftUnchanged(dir, mark)).toBe(true);
      put("sub/b.js", "export const MARKER_SUB_B = 2;\n");
      expect(leftUnchanged(dir, mark)).toBe(false);
      expect(changedSince(dir, mark.files)).toContain("sub");
    } finally { fs.rmSync(origin, { recursive: true, force: true }); }
  });
});
