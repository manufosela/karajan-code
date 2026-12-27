// HU-6210: kj pr, publish-pr and verify-pr accept an unsigned critical seal by judging it against the PR base.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prCommand } from "../../src/commands/pr.js";
import { uncoveredCommits } from "../../src/git/pr-branch.js";
import { renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { canonicalPayload } from "../../src/harden/phone-sign.js";
import { SECURITY_LEVEL_FILE, signedFilesOf } from "../../src/harden/security-level.js";
import { PROVENANCE_FILE } from "../../src/harden/supervisor-commit.js";
import { savePlan } from "../../src/plan/plan-store.js";
import { verifiedSupervisorFiles } from "../../src/policy/supervisor-verify.js";
import { publishPrReview } from "../../src/review/publish-pr.js";
import { isSealCommit, rangeIsOnlySeals, sealJudgeBase } from "../../src/review/seal-commit.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { runCommand } from "../../src/utils/process.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

vi.mock("../../src/policy/supervisor-verify.js", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, verifiedSupervisorFiles: vi.fn(real.verifiedSupervisorFiles) };
});

const HOOK = ".karajan/hooks/pre-commit";
const POLICY = ".karajan/policy.yml";
const WORKFLOW = ".github/workflows/kj-verdicts.yml";
const GEN = { profile: "standard", cmds: {}, baseBranch: "main", globalHooksDir: "$HOME/.git-hooks" };
const wf = (v) => `name: kj\non: pull_request_target\njobs:\n  v:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx -y karajan-code@${v} review --check\n`;
const sha = (s) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

const FAKE_GH = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), p = process.env.KJ_TEST_GH_FIXTURE, fx = JSON.parse(readFileSync(p, "utf8"));
const flag = (ns) => { for (let i = 0; i < args.length; i += 1) { if (ns.includes(args[i])) return args[i + 1] ?? null; const h = ns.find((n) => args[i].startsWith(n + "=")); if (h) return args[i].slice(h.length + 1); } return null; };
const emit = (d) => { const e = flag(["--jq", "-q"]); const v = e ? e.replace(/^\\./, "").split(".").reduce((a, k) => a?.[k], d) : d; process.stdout.write((typeof v === "string" ? v : JSON.stringify(v)) + "\\n"); };
if (args[0] === "repo") { emit({ nameWithOwner: "acme/app" }); process.exit(0); }
if (args[0] === "pr" && args[1] === "view") {
  if (!fx.pr) { process.stderr.write("no pull requests found for branch\\n"); process.exit(1); }
  const head = execFileSync("git", ["-C", fx.originDir, "rev-parse", "refs/heads/" + fx.pr.headRefName], { encoding: "utf8" }).trim();
  const log = execFileSync("git", ["-C", fx.originDir, "log", "--reverse", "--format=%H\\t%s", "refs/heads/main..refs/heads/" + fx.pr.headRefName], { encoding: "utf8" }).trim();
  const commits = log ? log.split("\\n").map((r) => { const [oid, messageHeadline] = r.split("\\t"); return { oid, messageHeadline }; }) : [];
  emit({ ...fx.pr, headRefOid: head, commits }); process.exit(0);
}
if (args[0] === "pr" && args[1] === "create") {
  const head = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim();
  const url = "https://github.com/acme/app/pull/77";
  fx.pr = { number: 77, state: "OPEN", url, baseRefName: "main", headRefName: head };
  writeFileSync(p, JSON.stringify(fx)); process.stdout.write(url + "\\n"); process.exit(0);
}
if (args[0] === "api" && args.includes("graphql")) { process.stdout.write(""); process.exit(0); }
if (args[0] === "api" && args.some((a) => a.endsWith("/reviews"))) {
  if (args.includes("POST")) { fx.reviews.push({ body: (args.find((a) => a.startsWith("body=")) ?? "").slice(5), author_association: "OWNER" }); writeFileSync(p, JSON.stringify(fx)); process.exit(0); }
  process.stdout.write(JSON.stringify(fx.reviews) + "\\n"); process.exit(0);
}
process.stdout.write("{}\\n");
`;

let root, originDir, repo, other, savedEnv, phone;
const ENV_KEYS = ["PATH", "KJ_PLANS_DIR", "KJ_PRIVACY_CONFIG", "KJ_TEST_GH_FIXTURE", "GH_REPO", "GH_HOST", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"];
const gitIn = (dir, args) => execFileSync("git", ["-C", dir, ...args], { env: isolatedGitEnv(), encoding: "utf8", stdio: "pipe" });
const put = (dir, rel, text) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const commitIn = (dir, msg, files) => {
  for (const [k, v] of Object.entries(files)) put(dir, k, v);
  gitIn(dir, ["add", ...Object.keys(files)]);
  gitIn(dir, ["-c", "user.name=Human", "-c", "user.email=human@example.test", "commit", "-qm", msg]);
  return gitIn(dir, ["rev-parse", "HEAD"]).trim();
};
const advanceOrigin = (msg, files) => {
  gitIn(other, ["pull", "--ff-only", "-q", "origin", "main"]);
  const oid = commitIn(other, msg, files);
  gitIn(other, ["push", "-q", "origin", "main"]);
  return oid;
};
const newPhone = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") };
};
const signChallenge = (files) => {
  const c = { cid: "c1", nonce: "n1", project: "demo", v: 2, kjVersion: "9.9.9", issuedMs: 1, expiresMs: 2 };
  return { ...c, signer: phone.publicKey, signature: sign(null, Buffer.from(canonicalPayload({ ...c, files })), phone.privateKey).toString("base64") };
};
const sealProvenance = ({ files, kjVersion = "9.9.9", signed = false } = {}) =>
  JSON.stringify({ kj_version: kjVersion, generation: GEN, files, ...(signed ? { signature: signChallenge(files) } : {}) });

function makeSealCommit({ dir = repo, policyText = "version: 1\n", wfText = wf("5.29.0"), hookText = renderCanonicalHook("pre-commit", GEN), extra = {}, provFiles, kjVersion = "9.9.9", signed = false } = {}) {
  const files = provFiles ?? [
    ...(hookText === null ? [] : [{ file: HOOK, sha256: sha(hookText) }]),
    { file: POLICY, sha256: sha(policyText) },
    { file: WORKFLOW, sha256: sha(wfText) },
  ];
  const entries = { ...(hookText === null ? {} : { [HOOK]: hookText }), [PROVENANCE_FILE]: sealProvenance({ files, kjVersion, signed }), ...extra };
  return commitIn(dir, "chore(harden): sealed", entries);
}

function ghRun({ dir = repo, headRefName = "feat/seal", baseRefName = "main", reviews = [], posted = [] } = {}) {
  return async (cmd, args, opts) => {
    if (cmd === "git") return runCommand(cmd, args, opts);
    if (cmd === "gh" && args[0] === "label") return { exitCode: 0, stdout: "" };
    if (cmd === "gh" && args[0] === "pr") {
      const head = gitIn(dir, ["rev-parse", headRefName]).trim();
      const log = gitIn(dir, ["log", "--reverse", "--format=%H\t%s", `origin/${baseRefName}..${headRefName}`]).trim();
      const commits = log ? log.split("\n").map((r) => { const [oid, messageHeadline] = r.split("\t"); return { oid, messageHeadline }; }) : [];
      return { exitCode: 0, stdout: JSON.stringify({ headRefOid: head, commits, baseRefName, author: { login: "dev", is_bot: false }, isCrossRepository: false }) };
    }
    if (cmd === "gh" && args.includes("graphql")) return { exitCode: 0, stdout: "" };
    if (cmd === "gh" && args.includes("POST") && args.some((a) => a.endsWith("/reviews"))) { posted.push(args.find((a) => a.startsWith("body=")).slice(5)); return { exitCode: 0, stdout: "{}" }; }
    if (cmd === "gh" && args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
    if (cmd === "gh" && args[0] === "api") return { exitCode: 0, stdout: args.some((a) => a.endsWith("/reviews")) ? JSON.stringify(reviews) : "[]" };
    return { exitCode: 0, stdout: "{}" };
  };
}

function seedBase({ bare = originDir, dir = repo, clone = other, withRoster = true, level = null } = {}) {
  const rec = level ? { level, since: "2026-10-10T00:00:00.000Z" } : null;
  const baseFiles = {
    [HOOK]: "#!/bin/sh\n# old\n",
    [POLICY]: "version: 1\n",
    [WORKFLOW]: wf("5.29.0"),
    [PROVENANCE_FILE]: '{"kj_version":"1.0.0","files":[]}',
    "src/app.js": "export const app = 1;\n",
    ...(withRoster ? { ".karajan/supervisor-signers.json": JSON.stringify({ signers: [{ publicKey: phone.publicKey }] }) } : {}),
    ...(rec && level === "max" ? { [SECURITY_LEVEL_FILE]: JSON.stringify(rec) } : {}),
    ...(rec && level === "critical" ? { [SECURITY_LEVEL_FILE]: JSON.stringify({ ...rec, signature: signChallenge(signedFilesOf(rec)) }) } : {}),
  };
  commitIn(dir, "chore: base", baseFiles);
  gitIn(dir, ["push", "-q", "-u", "origin", "main"]);
  gitIn(clone, ["clone", "-q", bare, "."]);
  gitIn(dir, ["checkout", "-qb", "feat/seal"]);
}

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  root = realpathSync(mkdtempSync(join(tmpdir(), "kj-unsign-crit-")));
  [originDir, repo, other] = ["origin.git", "repo", "other"].map((d) => join(root, d));
  mkdirSync(originDir); mkdirSync(other);
  phone = newPhone();
  gitIn(originDir, ["init", "--bare", "-q", "-b", "main"]);
  gitIn(root, ["clone", "-q", originDir, repo]);
  for (const [k, v] of [["GIT_CONFIG_GLOBAL", "/dev/null"], ["GIT_CONFIG_SYSTEM", "/dev/null"], ["GIT_CONFIG_NOSYSTEM", "1"], ["KJ_PRIVACY_CONFIG", join(root, "no-privacy.yml")]]) process.env[k] = v;
  vi.mocked(verifiedSupervisorFiles).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  rmSync(root, { recursive: true, force: true });
});

describe("HU-6210: unsigned critical seal judged against PR base", () => {
  it("accepts an unsigned critical seal across uncoveredCommits, rangeIsOnlySeals, publishPrReview, and kj pr without AI review", async () => {
    seedBase({ withRoster: true }); // default level is critical
    const sealSha = makeSealCommit();
    const lastVerify = () => [vi.mocked(verifiedSupervisorFiles).mock.calls.at(-1)?.[0], vi.mocked(verifiedSupervisorFiles).mock.results.at(-1)?.value];

    expect(await uncoveredCommits({ projectDir: repo, base: "main" })).toEqual([]);
    const [uCall, uRes] = lastVerify();
    expect(uCall?.base).toBeTruthy();
    expect(uRes?.complete).toBe(true);
    expect(await isSealCommit(repo, sealSha, runCommand, uRes, sealSha)).toBe(true);

    expect(await rangeIsOnlySeals({ projectDir: repo, range: "origin/main...HEAD", run: runCommand })).toBe(true);
    const [rCall, rRes] = lastVerify();
    expect(rCall?.base).toBeTruthy();
    expect(rRes?.complete).toBe(true);

    const posted = [];
    expect(await publishPrReview({ projectDir: repo, pr: 42, run: ghRun({ posted }) })).toMatchObject({ published: true, commits: 0 });
    const [pCall, pRes] = lastVerify();
    expect(pCall?.base).toBeTruthy();
    expect(pRes?.complete).toBe(true);
    expect(posted).toHaveLength(1);

    // Whole-way kj pr: roster, critical level, unsigned seal, no AI review requested.
    const bin = join(root, "bin"), plans = join(root, "plans"), fx = join(root, "gh.json");
    mkdirSync(bin); mkdirSync(plans);
    writeFileSync(join(bin, "gh"), FAKE_GH); chmodSync(join(bin, "gh"), 0o755);
    writeFileSync(fx, JSON.stringify({ originDir, pr: null, reviews: [] }));
    Object.assign(process.env, { PATH: `${bin}${delimiter}${savedEnv.PATH}`, KJ_PLANS_DIR: plans, KJ_TEST_GH_FIXTURE: fx });
    gitIn(repo, ["config", "user.name", "MARKER_AUTHOR"]);
    gitIn(repo, ["config", "user.email", "marker@example.test"]);
    await savePlan(repo, { planId: "p1", version: 2, hus: [{ id: "hu_6210", short_id: "HU-6210", title: "MARKER_SEAL", status: "running", acceptance_criteria: ["Given MARKER_GIVEN"] }] });
    const review = vi.fn(async () => ({ ok: true, exitCode: 0 }));
    const runRole = vi.fn(async () => ({ output: JSON.stringify({ title: "chore: MARKER_SEAL", body: "MARKER_BODY" }), provider: "claude", model: "MARKER_MODEL" }));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const prRes = await prCommand({ config: { projectDir: repo, coder: "claude", roles: { coder: { provider: "claude" } } }, flags: { card: "HU-6210", json: true }, deps: { review, runRole, wait: async () => {} } });
    expect(prRes).toMatchObject({ number: 77, published: true });
    expect(review).not.toHaveBeenCalled();
  });

  it("writes a line without the word signed explaining recomputation against the base, and verifyPrReview reads both new and older lines", async () => {
    seedBase({ withRoster: true, level: "critical" });
    const codeSha = commitIn(repo, "feat: code", { "src/a.js": "export const a = 2;\n" });
    await saveVerdict(repo, gitIn(repo, ["diff", `${codeSha}^`, codeSha]), { verdict: "approved", reviewer: "codex", sonar: { ran: true, covered: ["src/a.js"] } });
    const sealSha = makeSealCommit();

    const posted = [];
    expect(await publishPrReview({ projectDir: repo, pr: 42, run: ghRun({ posted }) })).toMatchObject({ published: true, commits: 1 });
    const sealLine = posted[0].split("\n").find((l) => l.includes(sealSha.slice(0, 7)));
    expect(sealLine).toMatch(/seal/i);
    expect(sealLine).toMatch(/without\s+(?:a\s+)?signature|no\s+signature/i);
    expect(sealLine).toMatch(/recomput/i);
    expect(sealLine).toMatch(/base/i);
    expect(sealLine).not.toMatch(/\bsigned\b/i);

    expect(await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun({ reviews: [{ body: posted[0], author_association: "OWNER" }] }) })).toMatchObject({ ok: true, sealCommits: [sealSha.slice(0, 7)], problems: [] });
    expect(await publishPrReview({ projectDir: repo, pr: 42, run: ghRun({ reviews: [{ body: posted[0], author_association: "OWNER" }] }) })).toMatchObject({ published: false });
    const olderBody = posted[0].replace(sealLine, `- \`${sealSha.slice(0, 7)}\` chore(harden): sealed: the owner's sealed act (kj harden --commit, signed), not an AI review`);
    expect(await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun({ reviews: [{ body: olderBody, author_association: "OWNER" }] }) })).toMatchObject({ ok: true, sealCommits: [sealSha.slice(0, 7)], problems: [] });
  });

  it("verifies in CI with no kj review using origin/<base> and merge-base rather than a stale local base", async () => {
    seedBase({ withRoster: true });
    // Local `main` stays behind at v1 while origin/main advances to v2, PR branches from v2, then origin/main advances again to v3.
    const v2 = advanceOrigin("chore: origin v2", { [POLICY]: "version: 2\n" });
    gitIn(repo, ["fetch", "-q", "origin"]);
    gitIn(repo, ["checkout", "-qB", "feat/seal", v2]);
    const sealSha = makeSealCommit({ policyText: "version: 2\n" });
    gitIn(repo, ["push", "-q", "-u", "origin", "feat/seal"]);
    advanceOrigin("chore: origin v3", { "README.md": "later\n", [POLICY]: "version: 3\n" });
    gitIn(repo, ["fetch", "-q", "origin"]);
    // Simulate CI checkout on stale local main while origin/main and origin/feat/seal are fetched refs.
    gitIn(repo, ["checkout", "-q", "main"]);

    expect(await sealJudgeBase(repo, runCommand, "origin/main", "origin/feat/seal")).toBe(v2);
    expect(await sealJudgeBase(repo, runCommand, "origin/main", "feat/seal")).toBe(v2);
    expect(await sealJudgeBase(repo, runCommand, "-bad", "origin/feat/seal")).toBeUndefined();
    expect(await uncoveredCommits({ projectDir: repo, base: "main", tip: "origin/feat/seal" })).toEqual([]);
    expect(await rangeIsOnlySeals({ projectDir: repo, range: "origin/main...origin/feat/seal", run: runCommand })).toBe(true);
    expect(await publishPrReview({ projectDir: repo, pr: 42, run: ghRun({ headRefName: "origin/feat/seal" }) })).toMatchObject({ published: true, commits: 0 });
    const v = await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun({ headRefName: "origin/feat/seal" }) });
    expect(v).toMatchObject({ ok: true, sealCommits: [sealSha.slice(0, 7)], problems: [] });
    const [vCall, vRes] = [vi.mocked(verifiedSupervisorFiles).mock.calls.at(-1)?.[0], vi.mocked(verifiedSupervisorFiles).mock.results.at(-1)?.value];
    expect(vCall?.base).toBeTruthy();
    expect(vRes?.complete).toBe(true);
  });

  it("allows only a kj pin bump on a workflow and rejects governance edits, hand edits, unlisted files, deletions, renames, stale hooks, and PR-moved base", async () => {
    seedBase({ withRoster: true });
    const bumpedWf = wf("5.30.0");
    const pinSha = makeSealCommit({ wfText: bumpedWf, extra: { [WORKFLOW]: bumpedWf } });
    expect(await uncoveredCommits({ projectDir: repo, base: "main" })).toEqual([]);
    expect(await rangeIsOnlySeals({ projectDir: repo, range: "origin/main...HEAD", run: runCommand })).toBe(true);
    expect(await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun() })).toMatchObject({ ok: true, sealCommits: [pinSha.slice(0, 7)], problems: [] });

    const cases = [
      ["governance edit", () => makeSealCommit({ policyText: "version: 99\n", extra: { [POLICY]: "version: 99\n" } })],
      ["workflow beyond pin", () => { const bad = `${wf("5.30.0")}      - run: echo MARKER_EXTRA\n`; return makeSealCommit({ wfText: bad, extra: { [WORKFLOW]: bad } }); }],
      ["hand-edited hook", () => makeSealCommit({ hookText: `${renderCanonicalHook("pre-commit", GEN)}# MARKER_HAND\n` })],
      ["unlisted file", () => makeSealCommit({ extra: { "src/MARKER_UNLISTED.js": "export const u = 1;\n" } })],
      ["verdict file in seal", () => makeSealCommit({ extra: { ".karajan/reviews/MARKER_VERDICT.json": '{"verdict":"approved"}\n' } })],
      ["deletion", () => { gitIn(repo, ["rm", "-q", POLICY]); return makeSealCommit({ provFiles: [{ file: HOOK, sha256: sha(renderCanonicalHook("pre-commit", GEN)) }, { file: POLICY, deleted: true }, { file: WORKFLOW, sha256: sha(wf("5.29.0")) }] }); }],
      ["rename", () => { gitIn(repo, ["mv", HOOK, ".karajan/hooks/post-merge"]); return commitIn(repo, "chore: rename", { ".karajan/hooks/post-merge": renderCanonicalHook("post-merge", GEN), [PROVENANCE_FILE]: sealProvenance({ files: [{ file: ".karajan/hooks/post-merge", sha256: sha(renderCanonicalHook("post-merge", GEN)) }, { file: POLICY, sha256: sha("version: 1\n") }, { file: WORKFLOW, sha256: sha(wf("5.29.0")) }] }) }); }],
      ["older template hook", () => makeSealCommit({ hookText: "#!/bin/sh\n# MARKER_OLD_TEMPLATE\n", kjVersion: "1.0.0" })],
      ["base moved by PR commit", () => { commitIn(repo, "chore: move policy", { [POLICY]: "version: 2\n" }); return makeSealCommit({ policyText: "version: 2\n" }); }],
    ];
    for (const [label, build] of cases) {
      gitIn(repo, ["checkout", "-qB", "feat/seal", "origin/main"]);
      const shaBad = build();
      const sealed = verifiedSupervisorFiles({ projectDir: repo, trackedOnly: true, ref: shaBad, base: "origin/main" });
      expect(await isSealCommit(repo, shaBad, runCommand, sealed, shaBad), label).toBe(false);
      expect((await uncoveredCommits({ projectDir: repo, base: "main" })).map((c) => c.sha), label).toContain(shaBad);
      expect(await rangeIsOnlySeals({ projectDir: repo, range: "origin/main...HEAD", run: runCommand }), label).toBe(false);
      await expect(publishPrReview({ projectDir: repo, pr: 42, run: ghRun() }), label).rejects.toThrow(shaBad.slice(0, 7));
      expect((await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun() })).ok, label).toBe(false);
    }
  });

  it("rejects both an ordinary commit with a hand-edited hook and a following unsigned seal recording its hash", async () => {
    seedBase({ withRoster: true });
    const handHook = `${renderCanonicalHook("pre-commit", GEN)}# MARKER_HAND_PRECEDING\n`;
    const ordinarySha = commitIn(repo, "feat: hand hook", { [HOOK]: handHook });
    const sealSha = makeSealCommit({
      hookText: null,
      provFiles: [{ file: HOOK, sha256: sha(handHook) }, { file: POLICY, sha256: sha("version: 1\n") }, { file: WORKFLOW, sha256: sha(wf("5.29.0")) }],
    });
    const sealed = verifiedSupervisorFiles({ projectDir: repo, trackedOnly: true, ref: sealSha, base: "origin/main" });
    expect(await isSealCommit(repo, ordinarySha, runCommand, sealed, sealSha)).toBe(false);
    expect(await isSealCommit(repo, sealSha, runCommand, sealed, sealSha)).toBe(false);
    expect((await uncoveredCommits({ projectDir: repo, base: "main" })).map((c) => c.sha)).toEqual([ordinarySha, sealSha]);
    expect(await rangeIsOnlySeals({ projectDir: repo, range: "origin/main...HEAD", run: runCommand })).toBe(false);
    await expect(publishPrReview({ projectDir: repo, pr: 42, run: ghRun() })).rejects.toThrow(new RegExp(`${ordinarySha.slice(0, 7)}.*${sealSha.slice(0, 7)}`));
    const verified = await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun() });
    expect(verified.ok).toBe(false);
    expect(verified.sealCommits).toBeUndefined();
  });

  it("rejects an unsigned seal at max security level, and keeps signed seals and no-roster repos unchanged", async () => {
    seedBase({ withRoster: true });
    const signedSha = makeSealCommit({ policyText: "version: 2\n", extra: { [POLICY]: "version: 2\n" }, signed: true });
    const signedPosted = [];
    expect(await uncoveredCommits({ projectDir: repo, base: "main" })).toEqual([]);
    expect(await publishPrReview({ projectDir: repo, pr: 42, run: ghRun({ posted: signedPosted }) })).toMatchObject({ published: true });
    expect(signedPosted[0]).toMatch(new RegExp(`\`${signedSha.slice(0, 7)}\`.*\\(kj harden --commit, signed\\)`));
    expect(await verifyPrReview({ projectDir: repo, pr: 42, run: ghRun() })).toMatchObject({ ok: true, sealCommits: [signedSha.slice(0, 7)] });

    for (const mode of ["max", "noRoster"]) {
      const sub = mkdtempSync(join(tmpdir(), `kj-${mode}-`));
      try {
        const bare = join(sub, "origin.git"), local = join(sub, "repo"), cl = join(sub, "other");
        mkdirSync(bare); mkdirSync(cl);
        gitIn(bare, ["init", "--bare", "-q", "-b", "main"]);
        gitIn(sub, ["clone", "-q", bare, local]);
        seedBase({ bare, dir: local, clone: cl, withRoster: mode === "max", level: mode === "max" ? "max" : null });
        const shaSeal = makeSealCommit({ dir: local });
        if (mode === "max") {
          expect((await uncoveredCommits({ projectDir: local, base: "main" })).map((c) => c.sha)).toEqual([shaSeal]);
          expect(await rangeIsOnlySeals({ projectDir: local, range: "origin/main...HEAD", run: runCommand })).toBe(false);
          expect((await verifyPrReview({ projectDir: local, pr: 42, run: ghRun({ dir: local }) })).ok).toBe(false);
        } else {
          const posted = [];
          expect(await uncoveredCommits({ projectDir: local, base: "main" })).toEqual([]);
          expect(await publishPrReview({ projectDir: local, pr: 42, run: ghRun({ dir: local, posted }) })).toMatchObject({ published: true });
          expect(posted[0]).toMatch(new RegExp(`\`${shaSeal.slice(0, 7)}\`.*\\(kj harden --commit, signed\\)`));
          expect(await verifyPrReview({ projectDir: local, pr: 42, run: ghRun({ dir: local }) })).toMatchObject({ ok: true, sealCommits: [shaSeal.slice(0, 7)] });
        }
      } finally {
        rmSync(sub, { recursive: true, force: true });
      }
    }
  });
});
