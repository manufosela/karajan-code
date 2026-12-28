// HU-5828 (ADR 0087): the card's flow is one table of states and legal transitions, derived from what kj already records.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import {
  CARD_STATES,
  CARD_STEPS,
  TRANSITIONS,
  cardState,
  checkTransition,
  deriveCardState,
  nextStep,
} from "../../src/hu/card-flow.js";

const BRANCH = "feat/HU-5828-card-flow-demo";
const CARD_ID = "HU-5828";
const CONTRACT_TEST_PATH = "tests/hu/marker-sample.test.js";

const EXPECTED_STATES = [
  "new",
  "tests_written",
  "red_checked",
  "red_again",
  "code_written",
  "rejected_1",
  "rejected_2",
  "rejected_3",
  "settled_by_solomon",
  "approved",
  "committed",
  "pr_open",
  "merged",
];

const EXPECTED_STEPS = [
  "test",
  "test_retry",
  "skeleton",
  "code",
  "code_retry",
  "review",
  "solomon",
  "commit",
  "pr",
  "merge",
];

const LEGAL_TRANSITIONS = [
  ["new", "test", "test"],
  ["tests_written", "test", "test"],
  ["tests_written", "test_retry", "test"],
  ["tests_written", "skeleton", "test"],
  ["red_checked", "code", "code"],
  ["red_again", "code", "code"],
  ["red_again", "code_retry", "code"],
  ["red_again", "test_retry", "code"],
  ["code_written", "review", "review"],
  ["code_written", "code_retry", "review"],
  ["code_written", "test_retry", "review"],
  ["rejected_1", "code_retry", "code_retry"],
  ["rejected_1", "test_retry", "code_retry"],
  ["rejected_1", "solomon", "code_retry"],
  ["rejected_2", "code_retry", "code_retry"],
  ["rejected_2", "test_retry", "code_retry"],
  ["rejected_2", "solomon", "code_retry"],
  ["rejected_3", "solomon", "solomon"],
  ["settled_by_solomon", "commit", "commit"],
  ["approved", "commit", "commit"],
  ["committed", "code", "pr"],
  ["committed", "pr", "pr"],
  ["committed", "test_retry", "pr"],
  ["pr_open", "merge", "merge"],
  ["pr_open", "code_retry", "merge"],
  ["pr_open", "test_retry", "merge"],
];

const NOTABLE_ILLEGAL_TRANSITIONS = [
  ["skip tests and code immediately", "new", "code", "test"],
  ["skip tests and review immediately", "new", "review", "test"],
  ["code before red is checked", "tests_written", "code", "test"],
  ["review before code is written", "red_checked", "review", "code"],
  ["re-run test once red is checked", "red_checked", "test", "code"],
  ["code again without retry when review is due", "code_written", "code", "review"],
  ["test again without retry when review is due", "code_written", "test", "review"],
  ["commit before review", "code_written", "commit", "review"],
  ["solomon with no open rejection", "code_written", "solomon", "review"],
  ["review the same rejected diff again (round 1)", "rejected_1", "review", "code_retry"],
  ["code without --retry on rejection (round 1)", "rejected_1", "code", "code_retry"],
  ["commit a rejected diff (round 1)", "rejected_1", "commit", "code_retry"],
  ["review the same rejected diff again (round 2)", "rejected_2", "review", "code_retry"],
  ["retry code at the 3-rejection gate", "rejected_3", "code_retry", "solomon"],
  ["retry tests at the 3-rejection gate", "rejected_3", "test_retry", "solomon"],
  ["review again at the 3-rejection gate", "rejected_3", "review", "solomon"],
  ["commit at the 3-rejection gate", "rejected_3", "commit", "solomon"],
  ["HU-5826: review a diff settled by Solomon", "settled_by_solomon", "review", "commit"],
  ["arbitrate again after Solomon settled", "settled_by_solomon", "solomon", "commit"],
  ["code again after Solomon settled", "settled_by_solomon", "code", "commit"],
  ["review an already approved diff", "approved", "review", "commit"],
  ["solomon on an already approved diff", "approved", "solomon", "commit"],
  ["open PR before committing", "approved", "pr", "commit"],
  ["merge before opening PR", "committed", "merge", "pr"],
  ["commit again with clean tree", "committed", "commit", "pr"],
  ["review on committed clean tree", "committed", "review", "pr"],
  ["open a second PR when one is open", "pr_open", "pr", "merge"],
  ["test without --retry when PR is open", "pr_open", "test", "merge"],
  ["solomon with no open conflict on PR", "pr_open", "solomon", "merge"],
  ["any step after merge (test)", "merged", "test", null],
  ["any step after merge (code)", "merged", "code", null],
  ["any step after merge (review)", "merged", "review", null],
  ["any step after merge (merge)", "merged", "merge", null],
];

const solomonApproval = (overrides = {}) => ({
  verdict: "approved",
  reviewer: "solomon:gemini",
  branch: BRANCH,
  issues: [],
  arbitration: { ruling: "approve", reasoning: "MARKER_SOLOMON_OK" },
  ...overrides,
});

const reviewerVerdict = (verdict, overrides = {}) => ({
  verdict,
  reviewer: "codex",
  branch: BRANCH,
  issues: verdict === "rejected" ? [{ id: "F1", severity: "high", description: "MARKER_ISSUE" }] : [],
  ...overrides,
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function listFiles(root) {
  if (!fs.existsSync(root)) return [];
  const found = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(full));
    else found.push(full);
  }
  return found.toSorted();
}

describe("card flow transition table (HU-5828 / ADR 0087)", () => {
  it("exposes the ADR 0087 states, steps, and one self-consistent frozen table", () => {
    expect(CARD_STATES).toEqual(EXPECTED_STATES);
    expect(CARD_STEPS).toEqual(EXPECTED_STEPS);
    expect(Object.isFrozen(CARD_STATES)).toBe(true);
    expect(Object.isFrozen(CARD_STEPS)).toBe(true);
    expect(Object.isFrozen(TRANSITIONS)).toBe(true);
    expect(Object.keys(TRANSITIONS)).toEqual(EXPECTED_STATES);

    const everyNextInLegal = CARD_STATES.every((state) => {
      const row = TRANSITIONS[state];
      return state === "merged"
        ? row.next === null && row.legal.length === 0
        : row.legal.includes(row.next) && row.legal.every((step) => CARD_STEPS.includes(step));
    });
    expect(everyNextInLegal).toBe(true);
  });

  it.each(LEGAL_TRANSITIONS)("allows legal transition %s -> %s (next=%s)", (state, step, expectedNext) => {
    const res = checkTransition(state, step);
    expect(res).toEqual({ legal: true, state, step, next: expectedNext });
    expect(nextStep(state)).toBe(expectedNext);
  });

  it.each(NOTABLE_ILLEGAL_TRANSITIONS)("refuses illegal transition: %s (%s -> %s, next=%s)", (_label, state, step, expectedNext) => {
    const res = checkTransition(state, step);
    expect(res.legal).toBe(false);
    expect(res.state).toBe(state);
    expect(res.step).toBe(step);
    expect(res.next).toBe(expectedNext);
    expect(typeof res.reason).toBe("string");
    expect(res.reason.length).toBeGreaterThan(0);
    if (expectedNext) expect(res.reason).toContain(expectedNext);
  });

  it("refuses reviewing a Solomon-settled diff naming Solomon and commit (HU-5826)", () => {
    const res = checkTransition("settled_by_solomon", "review");
    expect(res.legal).toBe(false);
    expect(res.next).toBe("commit");
    expect(res.reason).toMatch(/solomon/i);
    expect(res.reason).toContain("commit");
  });

  it("covers every illegal (state, step) pair in the full Cartesian product", () => {
    const illegalPairs = CARD_STATES.flatMap((state) =>
      CARD_STEPS.filter((step) => !TRANSITIONS[state].legal.includes(step)).map((step) => [state, step]),
    );
    const results = illegalPairs.map(([state, step]) => checkTransition(state, step));
    expect(illegalPairs.length).toBe(CARD_STATES.length * CARD_STEPS.length - LEGAL_TRANSITIONS.length);
    expect(results.every((r) => r.legal === false && r.next === TRANSITIONS[r.state].next && Boolean(r.reason))).toBe(true);
  });

  it("fails loudly on unknown states or unknown steps", () => {
    expect(() => checkTransition("nonexistent_state", "test")).toThrow(/state/i);
    expect(() => checkTransition("new", "nonexistent_step")).toThrow(/step/i);
    expect(() => nextStep("nonexistent_state")).toThrow(/state/i);
  });
});

describe("pure state derivation from recorded kj evidence (deriveCardState)", () => {
  const contract = (red) => ({ card: CARD_ID, files: [{ path: CONTRACT_TEST_PATH, sha256: sha256("MARKER_TEST") }], red });

  it.each([
    ["no contract, clean tree", {}, "new"],
    ["contract with unverified red and only test files", { contract: contract("unverified"), changedFiles: [CONTRACT_TEST_PATH] }, "tests_written"],
    ["contract with verified red and only test files", { contract: contract("verified"), changedFiles: [CONTRACT_TEST_PATH] }, "red_checked"],
    ["code written beyond the test contract", { contract: contract("verified"), changedFiles: [CONTRACT_TEST_PATH, "src/a.js"] }, "code_written"],
    ["code edited after rejection 1 (new diff, no verdict)", { contract: contract("verified"), changedFiles: ["src/a.js"], rejections: 1 }, "code_written"],
    ["rejected 1 of 3", { verdict: reviewerVerdict("rejected"), rejections: 1, changedFiles: ["src/a.js"] }, "rejected_1"],
    ["rejected 2 of 3", { verdict: reviewerVerdict("rejected"), rejections: 2, changedFiles: ["src/a.js"] }, "rejected_2"],
    ["rejected 3 of 3", { verdict: reviewerVerdict("rejected"), rejections: 3, changedFiles: ["src/a.js"] }, "rejected_3"],
    ["3 rejections hold even after editing diff", { verdict: null, rejections: 3, changedFiles: ["src/a.js"] }, "rejected_3"],
    ["Solomon reject ruling resets loop but stays rejected", { verdict: reviewerVerdict("rejected", { arbitration: { ruling: "reject" } }), rejections: 0, changedFiles: ["src/a.js"] }, "rejected_1"],
    ["gate rejection holding Solomon ruling is not settled yet", { verdict: reviewerVerdict("rejected", { reviewer: "diff-tests", heldRuling: solomonApproval() }), rejections: 1, changedFiles: ["src/a.js"] }, "rejected_1"],
    ["settled by Solomon approval (HU-5826)", { verdict: solomonApproval(), rejections: 0, changedFiles: ["src/a.js"] }, "settled_by_solomon"],
    ["approved by reviewer", { verdict: reviewerVerdict("approved"), rejections: 0, changedFiles: ["src/a.js"] }, "approved"],
    ["committed on branch even with test contract on disk", { contract: contract("verified"), commitsAhead: 1 }, "committed"],
    ["uncommitted changes after commit return to code_written", { commitsAhead: 1, changedFiles: ["src/a.js"] }, "code_written"],
    ["closed PR falls back to committed", { commitsAhead: 1, pr: { state: "closed" } }, "committed"],
    ["PR open on clean branch", { commitsAhead: 1, pr: { state: "open" } }, "pr_open"],
    ["uncommitted fix on open PR returns to code_written", { commitsAhead: 1, pr: { state: "open" }, changedFiles: ["src/a.js"] }, "code_written"],
    ["merged PR is terminal", { commitsAhead: 1, pr: { state: "merged" } }, "merged"],
  ])("derives %s -> %s", (_label, evidence, expected) => {
    const state = deriveCardState(evidence);
    expect(state).toBe(expected);
    expect(CARD_STATES).toContain(state);
  });
});

describe("cardState reads what kj already recorded without storing separate state", () => {
  let dir;

  const git = (...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], {
      env: isolatedGitEnv(),
      encoding: "utf8",
    });

  const writeContract = (red, body = "// MARKER_TEST_BODY\n") => {
    const testFile = path.join(dir, CONTRACT_TEST_PATH);
    fs.mkdirSync(path.dirname(testFile), { recursive: true });
    fs.writeFileSync(testFile, body);
    const contractFile = path.join(dir, ".karajan", "harness", "test-contract", `${CARD_ID}.json`);
    fs.mkdirSync(path.dirname(contractFile), { recursive: true });
    fs.writeFileSync(contractFile, JSON.stringify({ card: CARD_ID, files: [{ path: CONTRACT_TEST_PATH, sha256: sha256(body) }], red }));
  };

  const stageCode = (body) => {
    const codeFile = path.join(dir, "src", "feature.js");
    fs.mkdirSync(path.dirname(codeFile), { recursive: true });
    fs.writeFileSync(codeFile, body);
    git("add", "src/feature.js");
    return git("diff", "--cached");
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5828-")));
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "README.md"), "MARKER_BASE\n");
    git("add", "README.md");
    git("commit", "-qm", "base");
    git("checkout", "-qb", BRANCH);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("computes every ADR 0087 state from real kj artifacts and writes no separate state file", async () => {
    const beforeFiles = listFiles(path.join(dir, ".karajan"));
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("new");
    expect(listFiles(path.join(dir, ".karajan"))).toEqual(beforeFiles);
    expect(fs.existsSync(path.join(dir, ".kj"))).toBe(false);

    writeContract("unverified");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("tests_written");

    writeContract("verified");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("red_checked");

    const diff1 = stageCode("export const MARKER_FLOW_V1 = 1;\n");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("code_written");

    await saveVerdict(dir, diff1, reviewerVerdict("rejected"));
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("rejected_1");

    const diff2 = stageCode("export const MARKER_FLOW_V2 = 2;\n");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("code_written");

    await saveVerdict(dir, diff2, reviewerVerdict("rejected"));
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("rejected_2");

    const diff3 = stageCode("export const MARKER_FLOW_V3 = 3;\n");
    await saveVerdict(dir, diff3, reviewerVerdict("rejected"));
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("rejected_3");

    // 3 rejections hold even if the diff changes before Solomon rules
    stageCode("export const MARKER_FLOW_V4 = 4;\n");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("rejected_3");

    // Solomon settles the staged diff (HU-5826): review is refused, commit is next
    const diffSettled = stageCode("export const MARKER_FLOW_V3 = 3;\n");
    await saveVerdict(dir, diffSettled, solomonApproval());
    const settled = await cardState({ projectDir: dir, cardId: CARD_ID });
    expect(settled).toBe("settled_by_solomon");
    expect(checkTransition(settled, "review").legal).toBe(false);
    expect(checkTransition(settled, "commit").legal).toBe(true);

    // Committing moves to committed, then PR open, then merged
    git("add", CONTRACT_TEST_PATH);
    git("commit", "-qm", "feat: add card flow");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("committed");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID, pr: { state: "open" } })).toBe("pr_open");
    expect(await cardState({ projectDir: dir, cardId: CARD_ID, pr: { state: "merged" } })).toBe("merged");

    const snapshot = listFiles(path.join(dir, ".karajan"));
    expect(await cardState({ projectDir: dir, cardId: CARD_ID })).toBe("committed");
    expect(listFiles(path.join(dir, ".karajan"))).toEqual(snapshot);
  });

  it("computes approved state when a reviewer approves the staged diff", async () => {
    writeContract("verified");
    const diff = stageCode("export const MARKER_APPROVED = true;\n");
    await saveVerdict(dir, diff, reviewerVerdict("approved"));
    const state = await cardState({ projectDir: dir, cardId: CARD_ID });
    expect(state).toBe("approved");
    expect(checkTransition(state, "commit").legal).toBe(true);
    expect(checkTransition(state, "review").legal).toBe(false);
  });
});
