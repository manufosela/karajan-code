import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redRoundRoute } from "../../src/hu/card-cycle-red-tests.js";
import { cycleReview, cycleSolomon } from "../../src/hu/card-cycle-rulings.js";
import { cycleTest } from "../../src/hu/card-cycle-steps.js";
import { readCardEvents } from "../../src/hu/card-events.js";
import { runSolomonArbitration } from "../../src/review/solomon-arbitration.js";
import { checkVerdict } from "../../src/review/verdict-store.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD = "HU-6366";
const TEST = "tests/behaviour.test.js";
const FAILURE = "MARKER_BEHAVIOUR: expected 1 to equal 2";
const BROKEN = "MARKER_MISSING_MODULE: Cannot find module './absent.js'";
let dir, oldExit;
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv(), stdio: "pipe" });
const config = () => ({ projectDir: dir, roles: { coder: { provider: "claude" }, reviewer: { provider: "codex" }, solomon: { provider: "agy" } } });
const gate = (description) => ({ verdict: "rejected", reviewer: "diff-tests", issues: [{ severity: "high", description }] });
const review = (description, launch) => cycleReview({ config: config(), cardId: CARD, deps: { launch }, run: async () => gate(description) });
const commands = (launch) => launch.mock.calls.map(([call]) => call.command);
const evidence = () => JSON.stringify(readCardEvents(dir, CARD));

beforeEach(() => {
  oldExit = process.exitCode;
  dir = mkdtempSync(join(tmpdir(), "kj-red-cycle-"));
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "app.js"), "export const value = 1;\n");
  git("add", "app.js"); git("commit", "-qm", "base");
  git("checkout", "-qb", "feat/HU-6366-red");
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, TEST), "test('MARKER_BEHAVIOUR', () => {});\n");
  writeFileSync(join(dir, "app.js"), "export const value = 2;\n");
  git("add", "app.js", TEST);
});

describe("HU-6366 arbitration of red tests", () => {
  const output = `${TEST}: ${FAILURE}`;
  const seed = async () => {
    for (let round = 1; round <= 3; round += 1) {
      writeFileSync(join(dir, "app.js"), `export const value = ${round + 2};\n`);
      git("add", "app.js");
      await review(output, vi.fn(async () => ({ ok: true })));
    }
    return git("diff", "--cached");
  };
  const arbitrate = (diff, ruling, calls, ruleOnRedTests = true) => runSolomonArbitration({
    diff, position: "MARKER_POSITION", config: config(), projectDir: dir, hostAgent: "claude", ruleOnRedTests,
    detectAgents: async () => ["claude", "codex", "agy"].map((name) => ({ name, available: true })),
    createAgentFn: (provider) => ({ reviewTask: async ({ prompt }) => {
      calls.push({ provider, prompt });
      return { ok: true, output: JSON.stringify({ ruling, reasoning: "MARKER_REASON", recommendation: "MARKER_RECOMMENDATION", approach: "MARKER_APPROACH" }) };
    } }),
  });
  const solomon = (result, launch) => cycleSolomon({ config: config(), flags: { cycle: true }, cardId: CARD, deps: { launch }, run: async () => result });

  it("asks an independent arbiter about the output and keeps the approved gate closed", async () => {
    const diff = await seed();
    const calls = [];
    const ruling = await arbitrate(diff, "approve", calls);
    const launch = vi.fn(async () => ({ ok: true }));
    await solomon(ruling, launch);
    expect(calls).toHaveLength(1);
    expect(calls[0].provider).not.toBe("claude");
    expect(calls[0].prompt).toContain(FAILURE);
    expect(commands(launch)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect(evidence()).toContain(FAILURE);
    expect(evidence()).toContain("MARKER_REASON");
    expect((await checkVerdict(dir, diff)).ok).toBe(false);
  });

  it.each(["reject", "new_approach"])("sends the %s ruling to the coder", async (decision) => {
    const diff = await seed();
    const ruling = await arbitrate(diff, decision, []);
    const launch = vi.fn(async () => ({ ok: true }));
    await solomon(ruling, launch);
    expect(commands(launch)).toEqual([`kj code --card ${CARD} --brief --retry --cycle`]);
    expect((await checkVerdict(dir, diff)).ok).toBe(false);
  });

  it.each([[TEST, true], ["tests/other.test.js", false]])("after a reject, routes red file %s with human stop %s", async (file, stop) => {
    const diff = await seed();
    const ruling = await arbitrate(diff, "reject", []);
    await solomon(ruling, vi.fn(async () => ({ ok: true })));
    writeFileSync(join(dir, "app.js"), "export const value = 99;\n");
    git("add", "app.js");
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await review(`${file}: ${FAILURE}`, launch);
    if (stop) {
      expect(commands(launch)).toEqual([]);
      expect(JSON.stringify(result.cycle.stop)).toMatch(/human/i);
    } else expect(commands(launch)).toEqual([`kj code --card ${CARD} --brief --retry --cycle`]);
  });

  it("stops for a human with the arbiter's recommendation", async () => {
    const diff = await seed();
    const ruling = await arbitrate(diff, "human", []);
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await solomon(ruling, launch);
    expect(commands(launch)).toEqual([]);
    expect(result.cycle.stop).toBe("human");
    expect(evidence()).toContain("MARKER_RECOMMENDATION");
  });

  it("does not ask an arbiter for the same gate outside the cycle", async () => {
    const diff = await seed();
    const calls = [];
    await arbitrate(diff, "approve", calls, false);
    expect(calls).toEqual([]);
    expect((await checkVerdict(dir, diff)).ok).toBe(false);
  });
});
afterEach(() => { process.exitCode = oldExit; rmSync(dir, { recursive: true, force: true }); });

describe("HU-6366 red tests in the card cycle", () => {
  it("routes a verified failure from the second runner to the coder with the file and output", async () => {
    const diffTests = vi.fn(async () => ({ rejection: null, note: "MARKER_GATE_NOTE", unrun: [TEST] }));
    const runTests = vi.fn(async () => ({ status: "verified", output: FAILURE }));
    const result = await redRoundRoute({ projectDir: dir, files: [TEST], diffTests, runTests });
    expect(result.next).toBe("code_retry");
    expect(result.extra.redTests.coder).toContain(TEST);
    expect(result.extra.redTests.coder).toContain(FAILURE);
  });

  it("routes an assertion failure at the diff-tests gate to the coder with the failure as its task", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await review(`${TEST}: ${FAILURE}`, launch);
    expect(commands(launch)).toEqual([`kj code --card ${CARD} --brief --retry --cycle`]);
    expect(result.cycle.stop).toBeUndefined();
    expect(evidence()).toContain(TEST);
    expect(evidence()).toContain(FAILURE);
  });

  it.each([BROKEN, "MARKER_SYNTAX: SyntaxError: Unexpected token in test file"])("returns a test that cannot run to the tester: %s", async (error) => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await review(`${TEST}: ${error}`, launch);
    expect(commands(launch)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect(result.cycle.stop).toBeUndefined();
    expect(evidence()).toContain(error);
  });

  it("returns an unrun test to the tester before an assertion failure goes to the coder", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    await review(`tests/broken.test.js: ${BROKEN}\n${TEST}: ${FAILURE}`, launch);
    expect(commands(launch)[0]).toBe(`kj test --card ${CARD} --retry --cycle`);
    expect(evidence()).toContain(BROKEN);
    expect(evidence()).toContain(FAILURE);
  });

  it("returns a tester round that cannot run to the tester with its error", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleTest({ config: config(), flags: { card: CARD, retry: true, cycle: true }, deps: { launch }, run: async () => ({ ok: false, error: `${TEST}: ${BROKEN}` }) });
    expect(commands(launch)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect(result.cycle.stop).toBeUndefined();
    expect(evidence()).toContain(BROKEN);
  });
});

describe("HU-6366 realistic vitest gate output", () => {
  const broken = "tests/broken.test.js";
  const assertion = ` FAIL  ${TEST} > MARKER_CASE\nAssertionError: MARKER_ASSERT\nExpected: Cannot find module ./absent.js imported from x\nReceived: not run: absent`;
  const loadError = ` FAIL  ${broken} [ ${broken} ]\nError: Cannot find module ./absent.js imported from /repo/${broken}`;
  const report = (files, states, output) => `${files.length} test file(s) of the diff fail with vitest: ${files.join(", ")}\n${states.join("\n")}\n${output}`;

  it("counts real assertion failures as coder returns and calls Solomon at the third", async () => {
    const { loopOfBranch } = await import("../../src/review/correction-rounds.js");
    const launch = vi.fn(async () => ({ ok: true }));
    const output = report([TEST], [`${TEST}: failed`], assertion);
    for (let round = 1; round <= 3; round += 1) {
      writeFileSync(join(dir, "app.js"), `export const value = ${round + 2};\n`);
      git("add", "app.js");
      await review(output, launch);
      expect((await loopOfBranch(dir)).loop).toHaveLength(round);
    }
    expect(commands(launch).slice(0, 2)).toEqual(Array(2).fill(`kj code --card ${CARD} --brief --retry --cycle`));
    expect(commands(launch)[2]).toContain("kj solomon");
    expect(evidence()).toContain("MARKER_ASSERT");
  });

  it("returns a real load failure to the tester without counting a rejection", async () => {
    const { loopOfBranch } = await import("../../src/review/correction-rounds.js");
    const launch = vi.fn(async () => ({ ok: true }));
    await review(report([broken], [`${broken}: failed to run: Error: Cannot find module ./absent.js`], loadError), launch);
    expect(commands(launch)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect((await loopOfBranch(dir)).loop).toHaveLength(0);
    expect(evidence()).toContain("Cannot find module");
  });

  it("separates a load failure from a matching phrase in an assertion before review", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const output = report([broken, TEST], [`${broken}: failed to run: Error: Cannot find module ./absent.js`, `${TEST}: failed`], `${loadError}\n${assertion}`);
    await review(output, launch);
    const event = readCardEvents(dir, CARD).findLast((entry) => entry.redTests);
    expect(commands(launch)).toEqual([`kj test --card ${CARD} --retry --cycle`]);
    expect(event.redTests.tester).toContain(broken);
    expect(event.redTests.tester).not.toContain("MARKER_ASSERT");
    expect(event.redTests.coder).toContain("MARKER_ASSERT");
    expect(event.redTests.coder).not.toContain(loadError);
  });

  it("sends an assertion quoting another run's entire failure to the coder", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const output = report([TEST], [`${TEST}: failed`], `${assertion}\n FAIL  tests/inner.test.js [ tests/inner.test.js ]\nError: Cannot find module ./absent.js`);
    await review(output, launch);
    expect(commands(launch)).toEqual([`kj code --card ${CARD} --brief --retry --cycle`]);
    expect(evidence()).toContain("tests/inner.test.js");
  });

  it.each([
    [`MARKER_ASSERT: Expected: Cannot find module ./absent.js; Received: not run: absent`, null],
    [`the tester's tests do not run: Cannot find module ./absent.js`, `kj test --card ${CARD} --retry --cycle`],
  ])("routes a tester refusal according to its actual cause: %s", async (error, command) => {
    const launch = vi.fn(async () => ({ ok: true }));
    const result = await cycleTest({ config: config(), flags: { card: CARD, retry: true, cycle: true }, deps: { launch }, run: async () => ({ ok: false, error }) });
    expect(commands(launch)).toEqual(command ? [command] : []);
    if (!command) expect(result.cycle.stop).toBeDefined();
  });
});
