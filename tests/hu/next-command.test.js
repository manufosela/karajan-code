import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CARD_STATES, TRANSITIONS } from "../../src/hu/card-flow.js";
import { STEP_COMMANDS, describeNext, formatNext, nextJson, readPrState, testerContract, userTurn, waitingNote } from "../../src/hu/next-command.js";

const PR = { state: "open", number: 42 };
const PR_401 = "could not read the PR state (HTTP 401: Bad credentials)";
const TASK_RETRY = "kj test --card HU-7 --retry --task-file <file>";
const UNVERIFIED_NOTE = "write in <file> why the red check could not be verified, for the tester";

describe("describeNext", () => {
  it.each(CARD_STATES.filter((s) => TRANSITIONS[s].next))("gives a literal command for %s", (state) => {
    const next = describeNext(state, "HU-1", { pr: PR, base: "main" });
    expect(next).toMatchObject({ state, step: TRANSITIONS[state].next, actor: "agent", user: null });
    expect(next.command).toMatch(/^(kj|git|gh) /);
    expect(next.command).not.toContain("$(");
  });

  it("the solomon step takes a position file", () => {
    expect(STEP_COMMANDS.solomon()).toBe("kj solomon --position-file <file>");
  });

  it("names the card in the commands that take one", () => {
    expect(describeNext("new", "HU-7").command).toBe("kj test --card HU-7");
    expect(describeNext("red_checked", "HU-7").command).toBe("kj code --card HU-7 --brief");
    expect(describeNext("rejected_1", "HU-7").command).toBe("kj code --card HU-7 --brief --retry");
    expect(describeNext("code_written", "HU-7").command).toBe("kj review --staged");
  });

  it("review with work outside the index: stage those paths by name first, never everything", () => {
    const next = describeNext("code_written", "HU-7", { outside: ["src/a.js", "src/new file.js"] });
    expect(next).toMatchObject({ command: "kj review --staged", before: "git --literal-pathspecs add -- 'src/a.js' 'src/new file.js'" });
    expect(next.before).not.toMatch(/-A|add \.|--all/);
    expect(nextJson({ card: "HU-7", ...next }).before).toBe(next.before);
    expect(formatNext({ card: "HU-7", ...next })).toContain("first: git --literal-pathspecs add -- 'src/a.js' 'src/new file.js'");
  });

  it("review with pathspec magic or a quote in the names: the note stages each path literally, nothing else", () => {
    const repo = mkdtempSync(join(tmpdir(), "kj-next-stage-"));
    // Only the temp repo's git: a GIT_* left by a hook running the suite (GIT_INDEX_FILE) would aim at another index.
    const run = { cwd: repo, encoding: "utf8", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))) };
    try {
      execFileSync("git", ["init", "-q"], run);
      for (const name of ["a[1].js", "a1.js", ":(glob)b.js", "b.js", "it's.js"]) writeFileSync(join(repo, name), "x\n");
      const { before } = describeNext("code_written", "HU-7", { outside: ["a[1].js", ":(glob)b.js", "it's.js"] });
      expect(before).toBe(String.raw`git --literal-pathspecs add -- 'a[1].js' ':(glob)b.js' 'it'\''s.js'`);
      execFileSync("sh", ["-c", before], run);
      expect(execFileSync("git", ["ls-files", "-z"], run).split("\0").filter(Boolean)).toEqual([":(glob)b.js", "a[1].js", "it's.js"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("review with nothing outside the index, or another step (including commit): no note", () => {
    expect(describeNext("code_written", "HU-7", { outside: [] }).before).toBeUndefined();
    expect(describeNext("approved", "HU-7", { outside: ["src/a.js"] }).before).toBeUndefined();
    expect(describeNext("red_checked", "HU-7", { outside: ["src/a.js"] }).before).toBeUndefined();
  });

  it("a contract whose tests drifted: runs kj test --card <id> --retry directly, no task file or restore needed", () => {
    const tester = { drifted: ["tests/a.test.js", "tests/b.test.js"], findings: null };
    const next = describeNext("tests_written", "HU-7", { tester });
    expect(next).toMatchObject({ step: "test_retry", command: "kj test --card HU-7 --retry" });
    expect(next.before).toBeUndefined();
  });

  it("an unverified red: a task file saying why, or the plain retry on the rejected review's findings", () => {
    expect(describeNext("tests_written", "HU-7", { tester: { drifted: [], findings: 0 } }))
      .toMatchObject({ step: "test_retry", command: TASK_RETRY, before: UNVERIFIED_NOTE });
    const plain = describeNext("tests_written", "HU-7", { tester: { drifted: [], findings: 1 } });
    expect(plain).toMatchObject({ step: "test_retry", command: "kj test --card HU-7 --retry" });
    expect(plain.before).toBeUndefined();
  });

  it("no contract is kj test, and a contract changes no other state's step", () => {
    expect(describeNext("tests_written", "HU-7").command).toBe("kj test --card HU-7");
    expect(describeNext("red_checked", "HU-7", { tester: { drifted: [], findings: 0 } }).command).toBe("kj code --card HU-7 --brief");
  });

  it("follows the card for commit, pr and merge", () => {
    expect(describeNext("approved", "HU-7").command).toBe("kj commit --card HU-7");
    expect(describeNext("approved", "HU-7").before).toBeUndefined();
    const pr = describeNext("committed", "HU-7", { base: "develop" });
    expect(pr.command).toBe("kj pr --card HU-7");
    expect(pr.command).not.toContain("gh pr create");
    expect(pr.after).toBeUndefined();
    const merge = describeNext("pr_open", "HU-7", { pr: PR });
    expect(merge.command).toBe("gh pr merge 42 --merge");
    expect(merge.when).toBe("once CI is green");
  });

  it("says no step is left once merged", () => {
    expect(describeNext("merged", "HU-7")).toEqual({ state: "merged", step: null, actor: null, command: null, user: null });
  });

  it("puts the user's turn before any step and proposes no command", () => {
    const user = { kind: "adr", ref: "ADR 0012", why: "Pick the store" };
    expect(describeNext("new", "HU-7", { user })).toEqual({ state: "new", step: "test", actor: "user", command: null, user });
    expect(describeNext("committed", "HU-7", { user, prUnknown: true }).actor).toBe("user");
  });

  it("proposes no PR command while the PR state is unknown, and keeps the steps that do not rest on it", () => {
    for (const state of ["committed", "pr_open"]) {
      expect(describeNext(state, "HU-7", { prUnknown: true }))
        .toEqual({ state, step: null, actor: null, command: null, user: null, prUnknown: true });
    }
    expect(describeNext("code_written", "HU-7", { prUnknown: true }).command).toBe("kj review --staged");
  });

  it("fails loudly on an unknown state", () => {
    expect(() => describeNext("nope", "HU-7")).toThrow(/state/);
  });

  it("covers every step of the flow", () => {
    for (const state of CARD_STATES) {
      const step = TRANSITIONS[state].next;
      if (step) expect(STEP_COMMANDS[step]).toBeDefined();
    }
  });
});

describe("testerContract", () => {
  const CONTRACT = { red: "unverified", files: [{ path: "tests/a.test.js", sha256: "ab" }] };
  const readWith = ({ contract = CONTRACT, drifted = [], rejected = null } = {}) => {
    const reviews = [];
    const readers = {
      read: (dir, id) => (dir === "/p" && id === "HU-7" ? contract : undefined),
      drift: (dir, recorded) => (dir === "/p" && recorded === contract ? drifted : undefined),
      review: async (opts) => { reviews.push(opts); return rejected; },
    };
    return { reviews, read: () => testerContract("/p", "HU-7", readers) };
  };

  it("is null without a contract", async () => {
    expect(await readWith({ contract: null }).read()).toBeNull();
  });

  it("names the drifted files and reads no review: kj test --retry refuses drifted tests before any finding", async () => {
    const { reviews, read } = readWith({ drifted: ["tests/a.test.js"], rejected: { count: 3 } });
    expect(await read()).toEqual({ drifted: ["tests/a.test.js"], findings: null });
    expect(reviews).toEqual([]);
  });

  it("counts the findings the rejected review left on the tester's files, none without a rejection", async () => {
    const found = readWith({ rejected: { count: 2 } });
    expect(await found.read()).toEqual({ drifted: [], findings: 2 });
    expect(found.reviews).toEqual([{ projectDir: "/p", files: ["tests/a.test.js"], optional: true }]);
    expect(await readWith().read()).toEqual({ drifted: [], findings: 0 });
  });
});

describe("userTurn", () => {
  const handoff = (over = {}) => ({
    id: "ef56ab78", command: "kj rules approve", why: "approve the rules", status: "pending", blocking: true, cwd: "/p", ...over,
  });
  const turn = (handoffs, adrs = []) => userTurn("/p", { listHandoffs: () => handoffs, listAdrs: async () => adrs });
  const RULES_TURN = { kind: "handoff", ref: "kj rules approve", why: "approve the rules" };
  const RULES_APART = [{ id: "ef56ab78", command: "kj rules approve" }];

  it("is null when nothing waits for the user", async () => {
    expect(await turn([])).toEqual({ user: null, pendingHandoffs: [] });
  });

  it("a blocking handoff of this worktree is the user's turn; a done one is not, a second one waits apart", async () => {
    const done = handoff({ id: "ab12cd34", command: "kj harden --commit", status: "done" });
    const second = handoff({ id: "12345678", command: "kj identity enroll-phone", cwd: "/p/" });
    expect(await turn([done, handoff(), second]))
      .toEqual({ user: RULES_TURN, pendingHandoffs: [{ id: "12345678", command: "kj identity enroll-phone" }] });
  });

  it("a non-blocking handoff is no turn: it waits apart", async () => {
    expect(await turn([handoff({ blocking: false })])).toEqual({ user: null, pendingHandoffs: RULES_APART });
  });

  it("a blocking handoff of another worktree is no turn either: it waits apart", async () => {
    expect(await turn([handoff({ cwd: "/other" })])).toEqual({ user: null, pendingHandoffs: RULES_APART });
  });

  it("names a proposed ADR by number and title, the handoffs that wait apart aside", async () => {
    const adrs = [{ number: 3, title: "Old", status: "accepted" }, { number: 12, title: "Pick the store", status: "proposed" }];
    expect(await turn([handoff({ blocking: false })], adrs))
      .toEqual({ user: { kind: "adr", ref: "ADR 0012", why: "Pick the store" }, pendingHandoffs: RULES_APART });
  });
});

describe("kj next writes nothing", () => {
  it("reading the user's turn and the PR leaves the project untouched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-next-"));
    try {
      mkdirSync(join(dir, ".karajan", "adrs"), { recursive: true });
      writeFileSync(join(dir, ".karajan", "adrs", "0001-x.md"), "# X\nStatus: proposed\n");
      const before = JSON.stringify(readdirSync(dir, { recursive: true }).sort());
      await userTurn(dir);
      await readPrState(dir, async () => JSON.stringify({ state: "OPEN", number: 1 }));
      expect(JSON.stringify(readdirSync(dir, { recursive: true }).sort())).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("readPrState", () => {
  it("reads the PR of the branch with gh pr view", async () => {
    const calls = [];
    const run = async (args) => { calls.push(args); return JSON.stringify({ state: "OPEN", number: 9 }); };
    expect(await readPrState("/p", run)).toEqual({ pr: { state: "open", number: 9 }, warning: null });
    expect(calls[0]).toEqual(["pr", "view", "--json", "state,number"]);
  });

  it("reads a merged PR as merged", async () => {
    const run = async () => JSON.stringify({ state: "MERGED", number: 9 });
    expect((await readPrState("/p", run)).pr).toEqual({ state: "merged", number: 9 });
  });

  it("no PR for the branch is no PR, without a warning", async () => {
    const run = async () => { throw Object.assign(new Error("x"), { stderr: "no pull requests found for branch" }); };
    expect(await readPrState("/p", run)).toEqual({ pr: null, warning: null });
  });

  it("a gh that fails leaves the PR unknown and names its error, from stderr when gh wrote one", async () => {
    const run = async () => {
      throw Object.assign(new Error("Command failed: gh pr view --json state,number"), { stderr: "HTTP 401: Bad credentials\n" });
    };
    expect(await readPrState("/p", run)).toEqual({ pr: null, warning: PR_401 });
  });

  it("a missing gh or an answer that does not parse leaves the PR unknown too", async () => {
    const missing = await readPrState("/p", async () => { throw new Error("spawn gh ENOENT"); });
    expect(missing).toEqual({ pr: null, warning: "could not read the PR state (spawn gh ENOENT)" });
    expect((await readPrState("/p", async () => "<html>")).warning).toMatch(/^could not read the PR state \(.*JSON/);
  });

  it("ignores a PR of another head branch, retries by current branch name, and keeps errors as warnings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kj-next-pr-"));
    try {
      const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
      const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@e", ...args], { env: gitEnv });
      git("init", "-q", "-b", "feat/part-2");
      const targetOf = (args) => { for (let i = 2; i < args.length; i += 1) { if (args[i] === "--json") { i += 1; continue; } if (!args[i].startsWith("-")) return args[i]; } return null; };
      const byName = (table) => async (args) => {
        const res = table[targetOf(args) ?? "tracked"];
        if (res instanceof Error) throw res;
        return JSON.stringify(res);
      };
      const noPr = Object.assign(new Error("none"), { stderr: "no pull requests found for branch" });
      expect(await readPrState(dir, byName({ tracked: { state: "MERGED", number: 1, headRefName: "feat/part-1" }, "feat/part-2": noPr }))).toEqual({ pr: null, warning: null });
      expect(await readPrState(dir, byName({ tracked: noPr, "feat/part-2": { state: "OPEN", number: 12, headRefName: "feat/part-2" } }))).toEqual({ pr: { state: "open", number: 12 }, warning: null });
      expect(await readPrState(dir, byName({ tracked: { state: "OPEN", number: 1, headRefName: "feat/part-1" }, "feat/part-2": noPr }))).toEqual({ pr: { state: "open", number: 1 }, warning: null });
      git("commit", "--allow-empty", "-qm", "init");
      git("branch", "feat/part-1");
      expect(await readPrState(dir, byName({ tracked: { state: "OPEN", number: 1, headRefName: "feat/part-1" }, "feat/part-2": { state: "OPEN", number: 9, headRefName: "other" } }))).toEqual({ pr: null, warning: null });
      const err503 = Object.assign(new Error("fail"), { stderr: "HTTP 503: Service Unavailable" });
      expect(await readPrState(dir, byName({ tracked: { state: "MERGED", number: 1, headRefName: "feat/part-1" }, "feat/part-2": err503 }))).toEqual({ pr: null, warning: "could not read the PR state (HTTP 503: Service Unavailable)" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("formatNext", () => {
  it("prints the state and the command", () => {
    expect(formatNext({ card: "HU-7", ...describeNext("new", "HU-7") })).toBe("HU-7: new\nnext: kj test --card HU-7");
  });

  it("prints the before, after and when notes", () => {
    expect(formatNext({ card: "HU-7", ...describeNext("pr_open", "HU-7", { pr: PR }) })).toBe("HU-7: pr_open\nnext: gh pr merge 42 --merge (once CI is green)");
    expect(formatNext({ card: "HU-7", ...describeNext("approved", "HU-7") })).toBe("HU-7: approved\nnext: kj commit --card HU-7");
    expect(formatNext({ card: "HU-7", ...describeNext("committed", "HU-7", { base: "main" }) })).toBe("HU-7: committed\nnext: kj pr --card HU-7");
    expect(formatNext({ card: "HU-7", state: "committed", step: "pr", actor: "agent", command: "kj pr --card HU-7", after: "MARKER_AFTER" })).toContain("then: MARKER_AFTER");
  });

  it("prints the user's turn with no command", () => {
    const user = { kind: "handoff", ref: "kj rules approve", why: "approve the rules" };
    expect(formatNext({ card: "HU-7", ...describeNext("new", "HU-7", { user }) }))
      .toBe("HU-7: new\nnext: yours, not the agent's (handoff kj rules approve): approve the rules");
  });

  it("states a warning", () => {
    expect(formatNext({ card: "HU-7", ...describeNext("new", "HU-7"), warning: "could not read the PR: boom" })).toContain("warning: could not read the PR: boom");
  });

  it("says the card is done when merged", () => {
    expect(formatNext({ card: "HU-7", ...describeNext("merged", "HU-7") })).toBe("HU-7: merged\nnext: nothing, the card is merged");
  });

  it("lists the handoffs that wait apart on their own line, the command kept", () => {
    const pendingHandoffs = [{ id: "ab12cd34", command: "kj harden --commit" }, { id: "ef56ab78", command: "kj rules approve" }];
    expect(formatNext({ card: "HU-7", ...describeNext("new", "HU-7"), pendingHandoffs }))
      .toBe("HU-7: new\nnext: kj test --card HU-7\npending for you: kj harden --commit; kj rules approve");
  });

  it("says the next step is unknown while the PR state is, and names the error", () => {
    expect(formatNext({ card: "HU-7", ...describeNext("committed", "HU-7", { prUnknown: true }), warning: PR_401 }))
      .toBe(`HU-7: committed\nnext: unknown, it depends on the PR, whose state could not be read\nwarning: ${PR_401}`);
  });
});

describe("nextJson", () => {
  it("carries the warning and the handoffs that wait apart", () => {
    const pendingHandoffs = [{ id: "ab12cd34", command: "kj harden --commit" }];
    const next = { card: "HU-7", ...describeNext("committed", "HU-7", { prUnknown: true }), pendingHandoffs, warning: PR_401 };
    expect(nextJson(next)).toEqual({ card: "HU-7", state: "committed", next: null, command: null,
      before: null, after: null, when: null, user: null, pendingHandoffs, warning: PR_401 });
  });

  it("states no warning as null and no handoff waiting apart as an empty list", () => {
    expect(nextJson({ card: "HU-7", ...describeNext("new", "HU-7") })).toEqual({ card: "HU-7", state: "new", next: "test",
      command: "kj test --card HU-7", before: null, after: null, when: null, user: null, pendingHandoffs: [], warning: null });
  });

  it("carries what goes with the command, as the text does: what to do first, after it and when", () => {
    const retry = nextJson({ card: "HU-7", ...describeNext("tests_written", "HU-7", { tester: { drifted: [], findings: 0 } }) });
    expect(retry).toMatchObject({ next: "test_retry", command: TASK_RETRY, before: UNVERIFIED_NOTE, after: null, when: null });
    expect(nextJson({ card: "HU-7", ...describeNext("committed", "HU-7", { base: "main" }) }).after).toBeNull();
    expect(nextJson({ card: "HU-7", ...describeNext("pr_open", "HU-7", { pr: PR }) }).when).toBe("once CI is green");
  });
});

describe("waitingNote", () => {
  it("quotes each waiting path safely and escapes unprintable characters", () => {
    expect(waitingNote(["src/b.js", "it's.js"])).toBe(String.raw`waiting for the next commit: 'src/b.js' 'it'\''s.js'`);
    const escaped = waitingNote([`src/MARKER_${String.fromCharCode(10, 27)}.js`]);
    expect(escaped).toContain("waiting for the next commit:");
    expect(escaped).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    expect(escaped).toContain(String.raw`\x0a\x1b`);
  });

  it("formatNext includes waitingNote only when waiting paths are present", () => {
    const base = { card: "HU-7", ...describeNext("code_written", "HU-7", { waiting: ["src/b.js"] }) };
    expect(formatNext(base)).toBe("HU-7: code_written\nnext: kj review --staged\nwaiting for the next commit: 'src/b.js'");
    expect(formatNext({ ...base, waiting: [] })).toBe("HU-7: code_written\nnext: kj review --staged");
  });
});
