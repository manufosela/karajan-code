import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { cycleSolomon } from "../../src/hu/card-cycle-rulings.js";
import { assertStep } from "../../src/hu/step-gate.js";

const CARD = "HU-7";
const TEST = "tests/feature.test.js";
const RETRY = `kj test --card ${CARD} --retry --cycle`;
const CONTENT = "it('MARKER_RED', () => { expect(false).toBe(true); });\n";
let dir;
const put = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { env: isolatedGitEnv() });
const hop = (event, card = CARD) => appendCardEvent(dir, card, event);
const gate = (step = "test_retry") => assertStep({ projectDir: dir, cardId: CARD, step, base: "main" });

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6087-")));
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n");
  put("src/feature.js", "export const MARKER_BASE = true;\n");
  git("add", "-A"); git("commit", "-qm", "base");
  git("checkout", "-qb", "feat/HU-7");
  put(TEST, CONTENT);
  put(`.karajan/harness/test-contract/${CARD}.json`, JSON.stringify({
    card: CARD, ranBy: "codex", red: "verified",
    files: [{ path: TEST, sha256: createHash("sha256").update(CONTENT).digest("hex") }],
  }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it.each([RETRY, `${RETRY} --base main`])("accepts the retry launched by the last cycle hop: %s", async (next) => {
  hop({ command: "kj solomon --cycle", outcome: "ruling approve", next });
  expect(await gate()).toMatchObject({ legal: true, state: "red_checked", step: "test_retry" });
});

it.each([
  ["no events", []],
  ["another next step", [{ command: "kj solomon --cycle", next: `kj code --card ${CARD} --brief --cycle` }]],
  ["a stopped hop", [{ command: "kj solomon --cycle", next: RETRY, stop: "human" }]],
  ["a retry followed by a later hop", [{ command: "kj solomon --cycle", next: RETRY }, { command: RETRY, next: "kj review --staged --cycle" }]],
  ["a retry followed by a stop", [{ command: "kj solomon --cycle", next: RETRY }, { stop: "anomaly" }]],
])("refuses a retry with %s and names the coder", async (_description, events) => {
  events.forEach((event) => hop(event));
  const result = await gate();
  expect(result).toMatchObject({ legal: false, state: "red_checked", step: "test_retry", reason: expect.stringContaining("kj code --card HU-7") });
});

it("does not take another card's retry hop as permission", async () => {
  hop({ command: "kj solomon --cycle", next: RETRY }, "HU-8");
  expect(await gate()).toMatchObject({ legal: false, state: "red_checked", reason: expect.stringContaining("kj code --card HU-7") });
});

it("leaves other steps from red_checked unchanged even with a retry hop", async () => {
  hop({ command: "kj solomon --cycle", next: RETRY });
  const [code, review, test] = await Promise.all([gate("code"), gate("review"), gate("test")]);
  expect([code.legal, review.legal, test.legal]).toEqual([true, false, false]);
  expect([code.state, review.state, test.state]).toEqual(["red_checked", "red_checked", "red_checked"]);
});

it("accepts the tester retry that Solomon launches after ruling for the coder", async () => {
  hop({ command: `kj code --card ${CARD} --brief --cycle`, outcome: "dispute against the tester", dispute: { against: "tester", target: TEST, position: "MARKER_DISPUTE", by: "claude" } });
  let observed;
  const launch = vi.fn(async ({ command }) => { observed = { command, gate: await gate() }; return { ok: true }; });
  const result = await cycleSolomon({
    config: { projectDir: dir, roles: { solomon: { provider: "gemini" } } }, flags: {}, cardId: CARD,
    deps: { launch }, run: vi.fn(), testDispute: async () => ({ ruling: "approve", reasoning: "MARKER_CODER_RIGHT", solomon: "gemini" }),
  });
  expect(result.cycle.next).toBe(RETRY);
  expect(launch).toHaveBeenCalledOnce();
  expect(observed).toMatchObject({ command: RETRY, gate: { legal: true, state: "red_checked", step: "test_retry" } });
});
