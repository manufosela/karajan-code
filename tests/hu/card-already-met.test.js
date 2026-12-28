// HU-6236: kj next names the two ways out of a card already met (greenFromStart): deliver its tests to review,
// or close it as already done with a reason (keeping untouched tester files under .karajan/harness/refused-tests/<id>).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { alreadyMetMove } from "../../src/hu/already-met.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { cardState } from "../../src/hu/card-flow.js";
import { alreadyMetCommand, alreadyMetOf, alternativeNote } from "../../src/hu/next-command.js";
import { assertStep, nextOf } from "../../src/hu/step-gate.js";
import { readCache } from "../../src/hu/team-board-cache.js";
import { keepRefused, prepareTakeAway } from "../../src/test/refused-run.js";
import { nextCommand } from "../../src/commands/next.js";
import { findHuToMove, huCommand } from "../../src/commands/hu.js";

const CARD = "HU-6236";
const BRANCH = `feat/${CARD}`;
const CONTRACT_REL = `.karajan/harness/test-contract/${CARD}.json`;
const REFUSED_REL = `.karajan/harness/refused-tests/${CARD}`;
const [TEST_A, TEST_B, CODE_FILE] = ["tests/a.test.js", "tests/b.test.js", "src/app.js"];
const PASS_A = "import { expect, it } from 'vitest';\nit('MARKER_PASS_A', () => { expect(1).toBe(1); });\n";
const PASS_B = "import { expect, it } from 'vitest';\nit('MARKER_PASS_B', () => { expect(2).toBe(2); });\n";
const DRIFT_A = "import { expect, it } from 'vitest';\nit('MARKER_DRIFT_A', () => { expect(3).toBe(3); });\n";
const DRIFT_B = "import { expect, it } from 'vitest';\nit('MARKER_DRIFT_B', () => { expect(4).toBe(4); });\n";
const CODE_CHANGED = "export const MARKER_APP = 2;\n";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const NO_PR = async () => { throw Object.assign(new Error("no pull request"), { stderr: "no pull requests found for branch" }); };

describe("card already met (HU-6236)", () => {
  let repo, plansDir, previousPlans, logs, warns, errors;

  const put = (rel, body) => {
    fs.mkdirSync(path.join(repo, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), body);
  };
  const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const exists = (rel) => fs.existsSync(path.join(repo, rel));
  const existsRefused = (rel) => fs.existsSync(path.join(repo, rel));
  const git = (...args) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv(), encoding: "utf8" });

  const seedCard = (taskType = "sw", status = "running") =>
    savePlan(repo, {
      planId: "p-6236",
      version: 2,
      hus: [{ id: "hu_6236", short_id: CARD, title: "MARKER_CARD_TITLE", status, claimed_by: "dev", task_type: taskType, acceptance_criteria: ["Given MARKER_AC"] }],
    });

  const writeContract = ({ red = "green", greenFromStart = true, files = [[TEST_A, PASS_A], [TEST_B, PASS_B]] } = {}) => {
    const entries = files.map(([file, body]) => {
      put(file, body);
      return { path: file, sha256: sha(body) };
    });
    const manifest = { card: CARD, red, ...(greenFromStart ? { greenFromStart: true } : {}), files: entries };
    put(CONTRACT_REL, JSON.stringify(manifest));
  };

  const runNext = async (json = false) => {
    const out = [];
    const res = await nextCommand({ config: { projectDir: repo }, flags: { card: CARD, base: "main", json }, log: (line) => out.push(line), runGh: NO_PR });
    return { res, text: out.join("\n") };
  };

  const move = (status, flags = {}) =>
    huCommand({ config: { projectDir: repo }, action: "move", args: [CARD, status], flags, deps: { boardConfig: async () => ({ backend: "local" }), who: "dev" } });

  const allOutput = () => [...logs, ...warns, ...errors].join("\n");

  beforeEach(() => {
    previousPlans = process.env.KJ_PLANS_DIR;
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-already-met-")));
    plansDir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-already-met-plans-"));
    process.env.KJ_PLANS_DIR = plansDir;
    [logs, warns, errors] = [[], [], []];
    vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.map(String).join(" ")));
    vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...a) => errors.push(a.map(String).join(" ")));
    git("init", "-q", "-b", "main");
    put(".gitignore", ".karajan/\n");
    put("package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "^4" } }));
    put(CODE_FILE, "export const MARKER_APP = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (previousPlans === undefined) delete process.env.KJ_PLANS_DIR;
    else process.env.KJ_PLANS_DIR = previousPlans;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(plansDir, { recursive: true, force: true });
  });

  it("derives code_written for greenFromStart tests alone, tests_written with code changed or drifted tests, and preserves non-greenFromStart states", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");

    put(CODE_FILE, CODE_CHANGED);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("tests_written");

    git("checkout", "--", CODE_FILE);
    put(TEST_A, DRIFT_A);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("tests_written");

    writeContract({ red: "green", greenFromStart: false });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("tests_written");
    put(CODE_FILE, CODE_CHANGED);
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("code_written");

    git("checkout", "--", CODE_FILE);
    writeContract({ red: "verified", greenFromStart: false });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("red_checked");
  });

  it("kj next names review with git add and --already-met without kj test, puts alternative in --json, and sets alternative null for other cards", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });

    const { res, text } = await runNext(false);
    expect(res.step).toBe("review");
    expect(text).toContain("git --literal-pathspecs add");
    expect(text).toContain(TEST_A);
    expect(text).toContain(TEST_B);
    expect(text).toContain("kj review --staged");
    expect(text.indexOf("git --literal-pathspecs add")).toBeLessThan(text.indexOf("kj review --staged"));
    expect(text).toContain(`kj hu move ${CARD} done --already-met "<reason>"`);
    expect(text).not.toContain("kj test");

    const { text: jsonText } = await runNext(true);
    expect(JSON.parse(jsonText)).toMatchObject({
      card: CARD,
      state: "code_written",
      next: "review",
      command: "kj review --staged",
      alternative: `kj hu move ${CARD} done --already-met "<reason>"`,
    });
    expect(JSON.parse(jsonText).before).toContain("git --literal-pathspecs add");

    writeContract({ red: "green", greenFromStart: false });
    await savePlan(repo, {
      planId: "p-6236",
      version: 2,
      hus: [{ id: "hu_6236", short_id: CARD, title: "MARKER_CARD_TITLE", status: "running", task_type: "add-tests", acceptance_criteria: ["Given MARKER_AC"] }],
    });
    const { text: otherJson } = await runNext(true);
    expect(JSON.parse(otherJson).alternative).toBeNull();
  });

  it("first way: staged tests review and approve to commit", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    git("add", TEST_A, TEST_B);
    expect(await assertStep({ projectDir: repo, cardId: CARD, step: "review", base: "main" })).toMatchObject({ legal: true, state: "code_written" });

    await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "codex", branch: BRANCH, issues: [] });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("approved");
    const { res } = await runNext(false);
    expect(res.step).toBe("commit");
    expect(res.command).toBe(`kj commit --card ${CARD}`);
    expect(await assertStep({ projectDir: repo, cardId: CARD, step: "commit", base: "main" })).toMatchObject({ legal: true, state: "approved" });
  });

  it("first way: a rejected verdict on the staged tests puts the card in rejected_1 with code_retry and test_retry legal", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    git("add", TEST_A, TEST_B);
    await saveVerdict(repo, git("diff", "--cached"), {
      verdict: "rejected",
      reviewer: "codex",
      branch: BRANCH,
      issues: [{ id: "R-1", severity: "high", file: TEST_A, line: 1, description: "MARKER_PROVES_NOTHING", suggested_fix: "assert real behavior" }],
    });
    expect(await cardState({ projectDir: repo, cardId: CARD, base: "main" })).toBe("rejected_1");
    expect(await assertStep({ projectDir: repo, cardId: CARD, step: "code_retry", base: "main" })).toMatchObject({ legal: true, state: "rejected_1" });
    expect(await assertStep({ projectDir: repo, cardId: CARD, step: "test_retry", base: "main" })).toMatchObject({ legal: true, state: "rejected_1" });
  });

  it("closes the card as already met with done_reason, removes the contract, moves untouched tests to refused-tests, and leaves changed ones named", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    put(TEST_B, DRIFT_B);

    await move("done", { alreadyMet: "MARKER_REASON" });
    const { hu } = await findHuToMove(repo, CARD);
    const out = allOutput();

    expect(hu.status).toBe("done");
    expect(hu.done_reason).toBe("MARKER_REASON");
    expect(exists(CONTRACT_REL)).toBe(false);
    expect(exists(TEST_A)).toBe(false);
    expect(existsRefused(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(PASS_A);
    expect(exists(TEST_B)).toBe(true);
    expect(read(TEST_B)).toBe(DRIFT_B);
    expect(exists(`${REFUSED_REL}/${TEST_B}.refused`)).toBe(false);
    expect(out).toContain(REFUSED_REL);
    expect(out).toContain(TEST_B);
  });

  it.each(["", "   ", "\t\n"])("refuses --already-met with empty or blank reason %j and changes nothing", async (reason) => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    const beforeContract = read(CONTRACT_REL);

    await expect(move("done", { alreadyMet: reason })).rejects.toThrow();
    const { hu } = await findHuToMove(repo, CARD);
    expect(hu.status).toBe("running");
    expect(hu.done_reason).toBeUndefined();
    expect(read(CONTRACT_REL)).toBe(beforeContract);
    expect([read(TEST_A), read(TEST_B), exists(REFUSED_REL)]).toEqual([PASS_A, PASS_B, false]);
  });

  it.each([
    ["no contract", "sw", null, `kj test --card ${CARD}`],
    ["verified red contract", "sw", "verified", `kj code --card ${CARD}`],
    ["add-tests green contract", "add-tests", "green", "kj review --staged"],
  ])("refuses --already-met for a card without greenFromStart (%s), naming its next command and changing nothing", async (_label, taskType, red, nextCmd) => {
    await seedCard(taskType);
    if (red) writeContract({ red, greenFromStart: false });

    await expect(move("done", { alreadyMet: "MARKER_REASON" })).rejects.toThrow(nextCmd);
    const { hu } = await findHuToMove(repo, CARD);
    expect(hu.status).toBe("running");
    expect(hu.done_reason).toBeUndefined();
    expect(exists(CONTRACT_REL)).toBe(Boolean(red));
    expect(exists(REFUSED_REL)).toBe(false);
  });

  it.each(["pending", "running", "failed", "skipped"])("refuses --already-met when moving to non-done status %s", async (status) => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });

    await expect(move(status, { alreadyMet: "MARKER_REASON" })).rejects.toThrow();
    const { hu } = await findHuToMove(repo, CARD);
    expect(hu.status).toBe("running");
    expect(hu.done_reason).toBeUndefined();
    expect(exists(CONTRACT_REL)).toBe(true);
  });

  it("kj hu move <id> done without --already-met behaves as today", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });

    await move("done");
    const { hu } = await findHuToMove(repo, CARD);
    expect(hu.status).toBe("done");
    expect(hu.done_reason).toBeUndefined();
    expect(exists(CONTRACT_REL)).toBe(true);
    expect([read(TEST_A), read(TEST_B), exists(REFUSED_REL)]).toEqual([PASS_A, PASS_B, false]);
  });

  it("unstages staged tester tests on --already-met so git status is clean and keepRefused copies stay", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    expect(keepRefused(repo, CODE_FILE, ".karajan/harness/refused-tests/MARKER_KEEP")).toBe(true);
    expect(existsRefused(`.karajan/harness/refused-tests/MARKER_KEEP/${CODE_FILE}.refused`)).toBe(true);
    expect(read(`.karajan/harness/refused-tests/MARKER_KEEP/${CODE_FILE}.refused`)).toBe(read(CODE_FILE));
    git("add", TEST_A, TEST_B);

    await move("done", { alreadyMet: "MARKER_REASON" });
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(exists(CONTRACT_REL)).toBe(false);
    expect([exists(TEST_A), exists(TEST_B)]).toEqual([false, false]);
    expect(existsRefused(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(true);
    expect(existsRefused(`${REFUSED_REL}/${TEST_B}.refused`)).toBe(true);
    expect([read(`${REFUSED_REL}/${TEST_A}.refused`), read(`${REFUSED_REL}/${TEST_B}.refused`)]).toEqual([PASS_A, PASS_B]);
  });

  it("keeps JSON move output to one document and sends contract notices to stderr", async () => {
    await seedCard("sw");
    writeContract();
    await move("done", { alreadyMet: "MARKER_REASON", json: true });
    expect(() => JSON.parse(logs.join("\n"))).not.toThrow();
    expect(JSON.parse(logs.join("\n"))).toMatchObject({ status: "done" });
    expect([...errors, ...warns].join("\n")).toContain("contract is taken away");
    expect([...errors, ...warns].join("\n")).toContain(REFUSED_REL);
  });

  it.each([false, true])("restores a retired base test deleted by the tester (staged: %s)", async (staged) => {
    const retired = "tests/old.test.js";
    await seedCard("sw");
    put(retired, PASS_A);
    git("add", retired);
    git("commit", "-qm", "base-test");
    git("branch", "-f", "main", "HEAD");
    writeContract({ files: [] });
    put(CONTRACT_REL, JSON.stringify({ ...JSON.parse(read(CONTRACT_REL)), retired: [retired] }));
    fs.unlinkSync(path.join(repo, retired));
    if (staged) git("add", retired);

    await move("done", { alreadyMet: "MARKER_REASON" });
    expect(exists(retired)).toBe(true);
    expect(read(retired)).toBe(PASS_A);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(exists(CONTRACT_REL)).toBe(false);
  });

  it("keeps a replacement at a retired test path and warns about it", async () => {
    const retired = "tests/old.test.js";
    await seedCard("sw");
    put(retired, PASS_A);
    git("add", retired);
    git("commit", "-qm", "base-test");
    git("branch", "-f", "main", "HEAD");
    writeContract({ files: [] });
    put(CONTRACT_REL, JSON.stringify({ ...JSON.parse(read(CONTRACT_REL)), retired: [retired] }));
    put(retired, DRIFT_A);

    await move("done", { alreadyMet: "MARKER_REASON" });
    expect(read(retired)).toBe(DRIFT_A);
    expect(warns.join("\n")).toContain(retired);
    expect(exists(CONTRACT_REL)).toBe(false);
  });

  it("records the close in card events, returns the move result from huCommand and alreadyMetMove, and exposes next helpers", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    const cmd = alreadyMetCommand(CARD);
    const note = alternativeNote(cmd);
    expect(cmd).toBe(`kj hu move ${CARD} done --already-met "<reason>"`);
    expect(note).toBe(`or, as the code already meets the card's criteria: ${cmd}`);
    expect([alreadyMetOf(repo, CARD, "code_written"), alreadyMetOf(repo, CARD, "tests_written")]).toEqual([true, false]);
    expect(await nextOf(repo, CARD, "code_written", { pr: null, base: "main", warning: null })).toContain(note);

    const moved = await move("done", { alreadyMet: "MARKER_REASON" });
    expect(moved).toMatchObject({ id: "hu_6236", status: "done" });
    expect(readCardEvents(repo, CARD).at(-1)).toMatchObject({ command: `kj hu move ${CARD} done --already-met`, reason: "MARKER_REASON" });

    writeContract({ red: "green", greenFromStart: true, files: [["tests/c.test.js", PASS_A]] });
    const runs = [];
    const direct = await alreadyMetMove({
      config: { projectDir: repo }, projectDir: repo, args: [CARD, "done"], flags: { alreadyMet: "MARKER_DIRECT" },
      run: async (f) => { runs.push(f); return { id: "hu_6236", status: "done" }; }, say: { log: () => {}, warn: () => {} },
    });
    expect(runs).toEqual([{ doneReason: "MARKER_DIRECT", noQueue: true }]);
    expect(direct).toMatchObject({ id: "hu_6236", status: "done" });
    expect(readCardEvents(repo, CARD).at(-1)).toMatchObject({ command: `kj hu move ${CARD} done --already-met`, reason: "MARKER_DIRECT" });
  });

  it("on a shared board without close reason: throws offline with no queue or file changes, and online warns and logs card events", async () => {
    const fakeManager = (online) => {
      const moves = [];
      const gate = async () => { if (!online) throw Object.assign(new Error("dial tcp: no such host"), { name: "BoardOfflineError" }); };
      return {
        moves, isId: (ref) => /^HU-\d+$/i.test(ref), claim: async () => gate(),
        list: async () => { await gate(); return [{ short_id: CARD, title: "MARKER_CARD_TITLE", status: "running", claimed_by: "dev" }]; },
        move: async (id, status, ...extra) => { await gate(); moves.push([id, status, ...extra]); },
      };
    };
    const sharedMove = (manager) => huCommand({
      config: { projectDir: repo }, action: "move", args: [CARD, "done"], flags: { alreadyMet: "MARKER_REASON" },
      deps: { boardConfig: async () => ({ backend: "github", repo: "acme/app" }), pinGhIdentity: () => {}, who: "dev", manager },
    });
    writeContract({ red: "green", greenFromStart: true });
    const offline = fakeManager(false);
    await expect(sharedMove(offline)).rejects.toThrow();
    expect(offline.moves).toEqual([]);
    expect(readCache(repo).queue).toEqual([]);
    expect([exists(CONTRACT_REL), read(TEST_A), read(TEST_B), exists(REFUSED_REL)]).toEqual([true, PASS_A, PASS_B, false]);

    const online = fakeManager(true);
    const res = await sharedMove(online);
    expect(res).toMatchObject({ id: CARD, status: "done" });
    expect(online.moves).toEqual([[CARD, "done"]]);
    expect(allOutput()).toContain("does not keep a close reason");
    expect(readCardEvents(repo, CARD).at(-1)).toMatchObject({ command: `kj hu move ${CARD} done --already-met`, reason: "MARKER_REASON" });
  });

  it("restores a contract test already in the base commit instead of deleting it, keeping the tester's version", async () => {
    await seedCard("sw");
    put(TEST_A, PASS_A);
    git("add", TEST_A);
    git("commit", "-qm", "base-test");
    git("branch", "-f", "main", "HEAD");
    const added = `${PASS_A}it('MARKER_ADDED', () => { expect(2).toBe(2); });\n`;
    writeContract({ red: "green", greenFromStart: true, files: [[TEST_A, added]] });

    await move("done", { alreadyMet: "MARKER_REASON" });
    expect(exists(TEST_A)).toBe(true);
    expect(read(TEST_A)).toBe(PASS_A);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(existsRefused(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(added);
    expect(exists(CONTRACT_REL)).toBe(false);
  });

  it("overwrites an earlier refused-tests copy when closing as already met", async () => {
    await seedCard("sw");
    put(`${REFUSED_REL}/${TEST_A}.refused`, DRIFT_A);
    writeContract({ red: "green", greenFromStart: true, files: [[TEST_A, PASS_A]] });

    await expect(move("done", { alreadyMet: "MARKER_REASON" })).resolves.toMatchObject({ id: "hu_6236", status: "done" });
    const { hu } = await findHuToMove(repo, CARD);
    expect(hu).toMatchObject({ status: "done", done_reason: "MARKER_REASON" });
    expect(exists(CONTRACT_REL)).toBe(false);
    expect(exists(TEST_A)).toBe(false);
    expect(existsRefused(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(true);
    expect(read(`${REFUSED_REL}/${TEST_A}.refused`)).toBe(PASS_A);
  });

  it("leaves a contract test whose index differs from disk on disk and in the index with a warning, moving the other", async () => {
    await seedCard("sw");
    writeContract({ red: "green", greenFromStart: true });
    put(TEST_A, DRIFT_A);
    git("add", TEST_A);
    put(TEST_A, PASS_A);
    await move("done", { alreadyMet: "MARKER_REASON" });
    const stagedA = (() => { try { return git("show", `:${TEST_A}`); } catch { return null; } })();
    expect(exists(TEST_A)).toBe(true);
    expect([read(TEST_A), stagedA, exists(`${REFUSED_REL}/${TEST_A}.refused`)]).toEqual([PASS_A, DRIFT_A, false]);
    expect(warns.join("\n")).toContain(TEST_A);
    expect(existsRefused(`${REFUSED_REL}/${TEST_B}.refused`)).toBe(true);
    expect([exists(TEST_B), read(`${REFUSED_REL}/${TEST_B}.refused`)]).toEqual([false, PASS_B]);
  });

  it("keeps a contract test modified while the board takes the close with a warning, moving the other", async () => {
    writeContract({ red: "green", greenFromStart: true });
    const manager = {
      isId: (ref) => /^HU-\d+$/i.test(ref),
      list: async () => [{ short_id: CARD, title: "MARKER_CARD_TITLE", status: "running", claimed_by: "dev" }],
      write: { move: async () => put(TEST_A, DRIFT_A), claim: async () => {} },
    };
    await huCommand({
      config: { projectDir: repo }, action: "move", args: [CARD, "done"], flags: { alreadyMet: "MARKER_REASON" },
      deps: { boardConfig: async () => ({ backend: "github", repo: "acme/app" }), pinGhIdentity: () => {}, who: "dev", manager },
    });
    expect(exists(TEST_A)).toBe(true);
    expect([read(TEST_A), exists(`${REFUSED_REL}/${TEST_A}.refused`)]).toEqual([DRIFT_A, false]);
    expect(warns.join("\n")).toContain(TEST_A);
    expect(existsRefused(`${REFUSED_REL}/${TEST_B}.refused`)).toBe(true);
    expect([exists(TEST_B), read(`${REFUSED_REL}/${TEST_B}.refused`)]).toEqual([false, PASS_B]);
    expect(prepareTakeAway(repo, CARD, []).folder).toBe(REFUSED_REL);
  });
});
