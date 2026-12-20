// HU-5833 (review): a used exception written another way, or copied into a linked worktree, stays used; the tree hashes by
// git's own ids (mode, symlink, any size), whatever the user's index marks, and by the bytes git add's filters drop, and refuses a
// submodule's uncommitted work; only a refusal its command enforces spends one, on the tree it was found for, kj review --staged's before its reviewer; signing reads the config.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "../review/_seed-rag-ledger.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { stepExceptCommand } from "../../src/commands/step-except.js";
import { canonicalPayload, verifySignedFiles } from "../../src/harden/phone-sign.js";
import { consumeStepException, findStepException, saveStepException, stepExceptionFiles, treeDiffHash } from "../../src/hu/step-exception.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { reviewRefusal, solomonRefusal } from "../../src/review/card-step.js";
import { cooldownAdvisories } from "../../src/review/dep-cooldown.js";
import { runOneShotReview } from "../../src/review/one-shot-review.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: vi.fn(async () => ({ verdict: "approved", reviewer: "codex", diffHash: "MARKER_HASH", issues: [] })) }));
vi.mock("../../src/review/sonar-pregate.js", async (o) => ({ ...(await o()), runSonarPregate: async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] }) }));
vi.mock("../../src/review/dep-cooldown.js", async (o) => ({ ...(await o()), cooldownAdvisories: vi.fn(async () => ({ young: [], unverified: [] })) }));

let repo; const at = (rel) => join(repo, rel);
const hashWith = (make) => { rmSync(at("link"), { force: true }); make(at("link")); return treeDiffHash(repo); };
const use = (step = "code", dir = repo, between = () => {}) => { const found = findStepException(dir, { card: "HU-7", step }); between(); return consumeStepException(dir, found); };
const consumeWith = (mode, between) => { chmodSync(at("run.sh"), mode); return use("code", repo, between); };
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, env: isolatedGitEnv(), encoding: "utf8" });
const PHONE = generateKeyPairSync("ed25519"), SIGNER = PHONE.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const CHALLENGE = { cid: "c-1", nonce: "n-1", project: "p", v: 2, kjVersion: "0", issuedMs: 1, expiresMs: 2 };
// The exception for `step` at the tree's current diff, signed by the phone and kept in each worktree of `dirs` with a roster that knows it.
const except = (step = "code", dirs = [repo]) => {
  const block = { card: "HU-7", step, diff: treeDiffHash(repo), why: "MARKER_WHY" };
  const signature = { ...CHALLENGE, signer: SIGNER, signature: sign(null, Buffer.from(canonicalPayload({ ...CHALLENGE, files: stepExceptionFiles(block) })), PHONE.privateKey).toString("base64") };
  const [file] = dirs.map((dir) => saveStepException(dir, { ...block, signature }));
  for (const dir of dirs) writeFileSync(join(dir, ".karajan/supervisor-signers.json"), JSON.stringify({ signers: [{ publicKey: SIGNER }] }));
  return { block, signature, file };
};
beforeEach(() => { repo = realpathSync(mkdtempSync(join(tmpdir(), "kj-step-exception-"))); git("init", "-q"); git("commit", "-qm", "base", "--allow-empty"); });
const [CWD, EXIT] = [process.cwd(), process.exitCode]; afterEach(() => { process.chdir(CWD); process.exitCode = EXIT; vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(repo, { recursive: true, force: true }); });
it("refuses an exception once only an untracked file's executable bit changed after signing, or the file was staged after its lookup, admits it with both back, and refuses it put back used with its signature's properties reordered, though that copy still verifies", () => {
  writeFileSync(at("run.sh"), "echo MARKER\n"); const { block, signature, file } = except();
  const reordered = Object.fromEntries(Object.entries(signature).toReversed());
  expect(verifySignedFiles({ sig: reordered, files: stepExceptionFiles(block), keys: new Set([signature.signer]) }).ok).toBe(true);
  expect(consumeWith(0o755)).toBeNull();
  expect(consumeWith(0o644, () => git("add", "run.sh"))).toBeNull(); git("rm", "-q", "--cached", "run.sh");
  expect(consumeWith(0o644)).toEqual({ why: "MARKER_WHY" });
  writeFileSync(file, JSON.stringify({ ...block, signature: reordered }));
  expect(consumeWith(0o644)).toBeNull();
});
it("hashes beside a staged binary past 1 MiB an untracked symlink by its own target: unlike a file of those bytes or a retarget to equal bytes, dangling too", () => {
  writeFileSync(at("big.bin"), randomBytes(3 << 20)); git("add", "big.bin");
  for (const name of ["a.txt", "b.txt"]) writeFileSync(at(name), "same\n");
  const hashes = [(path) => writeFileSync(path, "a.txt"), (path) => symlinkSync("a.txt", path), (path) => symlinkSync("b.txt", path)].map(hashWith);
  expect(new Set(hashes).size).toBe(3);
  expect(hashWith((path) => symlinkSync("missing.txt", path))).toMatch(/^[0-9a-f]{64}$/);
});
it("hashes the edit of a tracked file the user's index marks assume-unchanged or skip-worktree, marks git add trusts without reading the file", () => {
  for (const name of ["kept.txt", "skipped.txt"]) writeFileSync(at(name), "v1\n");
  git("add", "kept.txt", "skipped.txt"); git("commit", "-qm", "tracked");
  git("update-index", "--assume-unchanged", "kept.txt"); git("update-index", "--skip-worktree", "skipped.txt");
  const hashes = [treeDiffHash(repo)];
  for (const name of ["kept.txt", "skipped.txt"]) { writeFileSync(at(name), "v2\n"); hashes.push(treeDiffHash(repo)); }
  expect(new Set(hashes).size).toBe(3);
});
it.each([["a.gen", "kept\nMARKER_GEN\n"], ["a.txt", "kept\r\n"]])("refuses, unspent, an exception once %s holds bytes git add drops (a clean filter's, an eol conversion's) though git stores the same blob, and admits it with them gone", (file, dropped) => {
  git("config", "filter.drop.clean", "sed /MARKER_GEN/d"); writeFileSync(at(".gitattributes"), "*.gen filter=drop\n*.txt text\n"); writeFileSync(at(file), "kept\n");
  const blob = git("hash-object", file); except(); writeFileSync(at(file), dropped);
  expect([git("hash-object", file), use()]).toEqual([blob, null]); writeFileSync(at(file), "kept\n");
  expect(use()).toEqual({ why: "MARKER_WHY" });
});
it("refuses in a linked worktree with the same HEAD, staged and working trees an exception the main worktree already used", () => {
  const lane = at(".kj/lane"); git("worktree", "add", "-q", "--detach", lane); const { block } = except("code", [repo, lane]);
  expect([treeDiffHash(lane), use(), use("code", lane)]).toEqual([block.diff, { why: "MARKER_WHY" }, null]);
});
it.skipIf(process.getuid?.() === 0)("throws on a claim it cannot write for any reason but one already there, and admits the exception once the claim can be written", () => {
  except(); mkdirSync(at(".git/kj-step-exceptions"), { mode: 0o555 });
  expect(() => use()).toThrow(/EACCES/); chmodSync(at(".git/kj-step-exceptions"), 0o755);
  expect(use()).toEqual({ why: "MARKER_WHY" });
});
it("refuses, unspent, while a submodule holds an edit or a new file made after signing: its tree records only the commit", () => {
  const origin = at(".kj/sub-origin"); mkdirSync(origin, { recursive: true });
  git("-C", origin, "init", "-q"); writeFileSync(join(origin, "f.txt"), "v1\n"); git("-C", origin, "add", "f.txt"); git("-C", origin, "commit", "-qm", "v1");
  git("-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "lib"); git("commit", "-qm", "lib"); except();
  for (const file of ["lib/f.txt", "lib/new.txt"]) {
    writeFileSync(at(file), "MARKER_UNHELD\n");
    expect(() => use()).toThrow(/lib holds uncommitted work/);
    git("-C", at("lib"), "checkout", "-q", "--", "."); rmSync(at("lib/new.txt"), { force: true });
  }
  expect(use()).toEqual({ why: "MARKER_WHY" });
});
it("reads a review exception, spending none, only where kj review --staged enforces the refusal (on a settled diff), never one of kj solomon", async () => {
  const card = { huId: "HU-7" }; except("review"); except("solomon");
  expect(await reviewRefusal({ projectDir: repo, card })).toBeNull(); // new: the review runs, the table's refusal unenforced
  expect(await solomonRefusal({ projectDir: repo, card, diff: "" })).toMatch(/nothing to arbitrate/);
  expect([use("review"), use("solomon")]).toEqual([{ why: "MARKER_WHY" }, { why: "MARKER_WHY" }]);
  writeFileSync(at("a.js"), "export const a = 1;\n"); git("add", "a.js");
  await saveVerdict(repo, git("diff", "--cached"), { branch: git("branch", "--show-current").trim(), verdict: "approved", reviewer: "solomon:agy", issues: [], arbitration: { ruling: "approve", reasoning: "ok" } });
  except("review"); // read twice and spent by neither: kj review --staged spends it right before its reviewer
  expect([await reviewRefusal({ projectDir: repo, card }), await reviewRefusal({ projectDir: repo, card }), use("review"), await reviewRefusal({ projectDir: repo, card })])
    .toMatchObject([{ settled: true, exception: { why: "MARKER_WHY" } }, { exception: { why: "MARKER_WHY" } }, { why: "MARKER_WHY" }, { reviewer: "card-flow", settled: true, exception: null }]);
});
it("runs the reviewer once on a settled diff the user excepted, past Solomon's ruling, after a gate's rejection or a file staged while the gates ran spent no exception, and refuses the next review naming the commit", async () => {
  const proof = { sonar: { ran: true, projectKey: "t", covered: ["a.js"], uncovered: [], blocking: 0, advisory: 0, mode: "pass" }, rag: { mode: "pass", covered: ["a.js"], uncovered: [], queries: 1 } };
  git("checkout", "-qB", "main"); git("checkout", "-qb", "feat/HU-7-except"); writeFileSync(at("a.js"), "export const a = 1;\n"); git("add", "a.js");
  vi.stubEnv("KJ_PLANS_DIR", at(".karajan/plans")); vi.spyOn(console, "log").mockImplementation(() => {});
  await savePlan(repo, { planId: "p1", version: 2, hus: [{ id: "HU-7", short_id: "HU-7", title: "Except", status: "running", acceptance_criteria: ["AC"] }] });
  await saveVerdict(repo, git("diff", "--cached"), { verdict: "approved", reviewer: "solomon:agy", branch: "feat/HU-7-except", issues: [], arbitration: { ruling: "approve" }, ...proof });
  seedRagLedger(repo, ["a.js"]); process.chdir(repo); except("review");
  cooldownAdvisories.mockResolvedValueOnce({ young: [{ name: "MARKER_DEP", version: "1.0.0", hours: 1 }], unverified: [] });
  const review = () => reviewGateCommand({ config: { projectDir: repo, method_gates: { dep_cooldown: "block" } }, flags: { staged: true } });
  const stagedInLastGate = (file) => cooldownAdvisories.mockImplementationOnce(async () => { writeFileSync(at(file), "MARKER_MOVED\n"); git("add", file); return { young: [], unverified: [] }; });
  const run = async (staged) => { if (staged) stagedInLastGate(staged); const { reviewer } = await review(); if (staged) git("rm", "-qf", "--", staged); return reviewer; };
  // The cooldown stops the run before the reviewer; the retry gives back the ruling it held; a file staged after the lookup, kj's
  // state too (which the tree's hash leaves out), refuses the run unspent; with the tree put back the next spends the exception.
  expect([await run(), await run(), await run("b.js"), await run(".karajan/moved.json"), await run(), runOneShotReview.mock.calls.length]).toEqual(["dep-cooldown", "solomon:agy", "card-flow", "card-flow", "codex", 1]);
  expect(await review()).toMatchObject({ verdict: "rejected", reviewer: "card-flow", issues: [{ description: expect.stringMatching(/settled_by_solomon/) }] });
  expect(runOneShotReview).toHaveBeenCalledTimes(1);
});
it("reads the card's table with the project's base_branch, as the commands that use the exception do, and signs only a step one reads", async () => {
  git("branch", "-m", "marker-base"); const config = { projectDir: repo, base_branch: "marker-base" };
  const run = (over) => stepExceptCommand({ card: "HU-7", step: "code", why: "MARKER_WHY", projectDir: repo, deps: { env: { CLAUDECODE: "1" } }, ...over });
  await expect(run({})).rejects.toThrow(/base branch main not found/);
  await expect(run({ config })).rejects.toThrow(/acto humano/);
  for (const step of ["solomon", "commit", "pr", "merge"]) await expect(run({ config, step })).rejects.toThrow(/no command reads an exception/);
});
