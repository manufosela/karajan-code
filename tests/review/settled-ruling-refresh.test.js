// HU-5831: on a card's branch a settled diff's lapsed grant is still refreshed (HU-5835); with nothing to refresh, refused.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: vi.fn() }));
vi.mock("../../src/review/sonar-pregate.js", async (o) => ({ ...(await o()), runSonarPregate: async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] }) }));
const [BRANCH, cwd0, exit0] = ["feat/HU-5831-settled", process.cwd(), process.exitCode];
const PASS = { sonar: { ran: true, projectKey: "t", covered: ["a.js"], uncovered: [], blocking: 0, advisory: 0, mode: "pass" }, rag: { mode: "pass", covered: ["a.js"], uncovered: [], queries: 1 } }; // opens the commit
let dir;
const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { env: isolatedGitEnv(), encoding: "utf8" });
const put = (file, body) => fs.writeFileSync(path.join(dir, file), body);
const review = (flags = { staged: true }) => reviewGateCommand({ config: { projectDir: dir }, flags });
beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5831-settled-"))); vi.stubEnv("KJ_PLANS_DIR", path.join(dir, ".karajan", "plans"));
  git("init", "-q", "-b", "main"); put(".gitignore", ".karajan/\n"); put("a.js", "export const a = 0;\n"); git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", BRANCH);
  await savePlan(dir, { planId: "p1", version: 2, hus: [{ id: "HU-5831", short_id: "HU-5831", title: "Settled", status: "running", acceptance_criteria: ["AC"] }] });
  seedRagLedger(dir, ["a.js"]); process.chdir(dir); vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { process.chdir(cwd0); process.exitCode = exit0; vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });
it.each([["Sonar", { sonar: { ran: false, mode: "granted", reason: "server down" } }], ["RAG", { rag: { mode: "granted", covered: [], uncovered: [] } }]])("refreshes a settled diff's lapsed %s grant with no reviewer, then refuses it naming the commit", async (_gate, lapsed) => {
  put("a.js", "export const a = 1;\n"); git("add", "a.js"); const diff = git("diff", "--cached");
  const saved = await saveVerdict(dir, diff, { verdict: "approved", reviewer: "solomon:gemini", branch: BRANCH, issues: [], arbitration: { ruling: "approve" }, ...PASS, ...lapsed });
  expect((await review({ check: true })).ok).toBe(false); // the grant lapsed: its block no longer opens the commit
  const refreshed = await review();
  expect([refreshed.verdict, refreshed.eventId === saved.eventId, process.exitCode, (await review({ check: true })).ok]).toEqual(["approved", false, 0, true]);
  expect(await review()).toMatchObject({ verdict: "rejected", reviewer: "card-flow", issues: [{ description: expect.stringMatching(/settled_by_solomon[\s\S]*kj commit --card HU-5831/) }] }); // nothing left to refresh
  expect([process.exitCode, (await loadVerdict(dir, diffHash(diff))).eventId, runOneShotReview.mock.calls.length]).toEqual([1, refreshed.eventId, 0]);
});
