import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { binaryMerge, commit, dir, git, merge, reviewer, run, sonar, useBaseMergeRepo, write } from "./_base-merge-repo.js";

import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { rangeBaseline } from "../../src/review/merge-scope.js";
import { publishPrReview } from "../../src/review/publish-pr.js";
import { diffHash, loadVerdict, saveVerdict } from "../../src/review/verdict-store.js";
import { verifyPrReview } from "../../src/review/verify-pr.js";
import { followMergedContract } from "../../src/test/merged-contract.js";
import { runCommand } from "../../src/utils/process.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

describe("HU-6379: committed base merge review, verification and Sonar", () => {
  useBaseMergeRepo();

  it("verifies a baseline-qualified review whose scoped hash differs from the full span", async () => {
    const oid = merge();
    const from = git("rev-parse", `${oid}^`).trim();
    const tip = commit({ "CHANGELOG.md": "MARKER_BRANCH\nMARKER_BASE_CHANGE\nMARKER_RESOLUTION\nMARKER_FIX\n" }, "fix");
    const baseline = await rangeBaseline(dir, { from, to: tip }, "origin/main", runCommand);
    const fullHash = diffHash(git("diff", from, tip)).slice(0, 12);
    const scopedHash = diffHash(git("diff", baseline, tip)).slice(0, 12);
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    await run(`${from}..${tip}`);
    await saveVerdict(dir, git("diff", `${tip}^..${tip}`), { verdict: "approved", reviewer: "codex" });
    const posted = [];
    const pr = { headRefOid: tip, headRefName: "feature", baseRefName: "main", commits: [oid, tip].map((sha) => ({ oid: sha, messageHeadline: "work" })) };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((review) => JSON.stringify(review)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(fullHash).not.toBe(scopedHash);
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5).replace(fullHash, scopedHash);
    expect(body).toContain(`diff ${scopedHash}`);
    expect(body).toContain(`from tree ${baseline.slice(0, 12)}`);
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ ok: true });
  });

  it("publishes a full-range verdict with Sonar proof for upstream code after an unchanged binary conflict", async () => {
    const { from, oid, tip } = binaryMerge("above", false, true);
    seedRagLedger(dir, ["src/upstream.js", "src/a.js", "work.md"]);
    await run(`${from}..${tip}`);
    expect(sonar.mock.calls[0][0].stagedFiles.filter((file) => file.endsWith(".js"))).toEqual(["src/upstream.js"]);
    await saveVerdict(dir, git("diff", `${tip}^..${tip}`), { verdict: "approved", reviewer: "codex" });
    const pr = { headRefOid: tip, headRefName: "feature", baseRefName: "main", commits: [oid, tip].map((sha) => ({ oid: sha, messageHeadline: "work" })) };
    const gh = async (cmd, args, opts) => cmd === "git" ? runCommand(cmd, args, opts) : args[0] === "pr" ? { exitCode: 0, stdout: JSON.stringify(pr) } : { exitCode: 0, stdout: args.includes("POST") ? "{}" : "[]" };
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh })).toMatchObject({ published: true });
  });

  it("publishes and verifies Sonar proof for a scoped merge with external union attributes", async () => {
    commit({ "src/conflict.js": "MARKER_INITIAL\n" }, "prepare code");
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n", "src/conflict.js": "MARKER_BRANCH_CODE\n" }, "branch");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n", "src/conflict.js": "MARKER_BASE_CODE\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLVED\n");
    write("src/conflict.js", "MARKER_RESOLVED_CODE\n");
    git("add", "CHANGELOG.md", "src/conflict.js");
    git("commit", "-qm", "merge");
    const oid = git("rev-parse", "HEAD").trim();
    const attributes = path.join(dir, "MARKER_attributes");
    fs.writeFileSync(attributes, "* merge=union\n");
    git("config", "core.attributesFile", attributes);
    seedRagLedger(dir, ["CHANGELOG.md", "src/conflict.js"]);
    await run(`${oid}^..${oid}`);
    const posted = [];
    const pr = { headRefOid: oid, headRefName: "feature", baseRefName: "main", commits: [{ oid, messageHeadline: "merge" }] };
    const gh = (reviews = []) => async (cmd, args, opts) => {
      if (cmd === "git") return runCommand(cmd, args, opts);
      if (args[0] === "pr") return { exitCode: 0, stdout: JSON.stringify(pr) };
      if (args.includes("POST") && args.some((arg) => arg.endsWith("/reviews"))) { posted.push(args); return { exitCode: 0, stdout: "{}" }; }
      if (args.includes("--jq")) return { exitCode: 0, stdout: reviews.map((r) => JSON.stringify(r)).join("\n") };
      return { exitCode: 0, stdout: "[]" };
    };
    expect(sonar.mock.calls[0][0].stagedFiles).toContain("src/conflict.js");
    expect(await publishPrReview({ projectDir: dir, pr: 7, run: gh() })).toMatchObject({ published: true });
    const body = posted[0].find((arg) => arg.startsWith("body=")).slice(5);
    expect(body).toContain("sonar ok");
    expect(await verifyPrReview({ projectDir: dir, pr: 7, run: gh([{ body, author_association: "OWNER" }]) })).toMatchObject({ ok: true });
  });

  it.each([[false, "block", "pr-size"], [true, "block", "pr-size"], [false, "warn", "policy"], [true, "warn", "policy"]])(
    "enforces %s later commit, %s size mode against a locally driven merge", async (later, mode, gate) => {
      commit({ "src/conflict.js": "MARKER_INITIAL\n" }, "prepare");
      git("checkout", "-qb", "feature");
      commit({ "src/conflict.js": "MARKER_BRANCH\n" }, "branch");
      git("checkout", "-q", "main");
      const base = commit({ "src/conflict.js": "MARKER_BASE\n" }, "base");
      git("update-ref", "refs/remotes/origin/main", base);
      git("checkout", "-q", "feature");
      const attributes = path.join(dir, "MARKER_attributes");
      fs.writeFileSync(attributes, "src/conflict.js merge=mine\n");
      git("config", "core.attributesFile", attributes);
      git("config", "merge.mine.driver", "true");
      git("merge", "--no-commit", "--no-ff", "main");
      write("src/conflict.js", `${Array.from({ length: 260 }, (_, i) => `const MARKER_LINE_${i} = ${i};`).join("\n")}\n`);
      git("add", "src/conflict.js");
      git("commit", "-qm", "resolve merge");
      const oid = git("rev-parse", "HEAD").trim();
      // Make the configured driver produce the already committed resolution on recomputation.
      git("config", "merge.mine.driver", `cp ${path.join(dir, "src/conflict.js")} %A`);
      const tip = later ? commit({ "CHANGELOG.md": "MARKER_FIX\n" }, "fix") : oid;
      if (gate === "policy") write(".karajan/policy.yml", "version: 1\ninvariants:\n  - { id: loc, kind: diff-threshold, metric: net_lines_added, max: 200, enforcement: deny }\n");
      seedRagLedger(dir, ["src/conflict.js", "CHANGELOG.md"]);
      const result = await reviewGateCommand({ config: { projectDir: dir, method_gates: { commit_size: mode } }, flags: { range: `${oid}^..${tip}` }, logger: { info() {}, warn() {}, error() {} } });
      expect(result).toMatchObject({ verdict: "rejected", reviewer: gate });
      expect(reviewer).not.toHaveBeenCalled();
    },
  );

  it("requires Sonar evidence for merge-only code reverted by a later commit", async () => {
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ "CHANGELOG.md": "MARKER_BASE\n", "src/upstream.js": "const MARKER_BASE = 1;\n" }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLVED\n");
    write("src/upstream.js", "const MARKER_MANUAL = 2;\n");
    git("add", "CHANGELOG.md", "src/upstream.js");
    git("commit", "-qm", "merge");
    const oid = git("rev-parse", "HEAD").trim();
    const from = git("rev-parse", `${oid}^`).trim();
    const tip = commit({ "src/upstream.js": "const MARKER_BASE = 1;\n" }, "restore base");
    const range = `${from}..${tip}`;
    seedRagLedger(dir, ["CHANGELOG.md", "src/upstream.js"]);
    expect((await run(range)).verdict).toBe("approved");
    const hash = diffHash(git("diff", range));
    const approved = await loadVerdict(dir, hash);
    expect(approved.sonar.covered).toContain("src/upstream.js");
    await saveVerdict(dir, git("diff", range), { ...approved, sonar: { ran: false, reason: "MARKER_DISABLED" } });
    const check = () => reviewGateCommand({ config: { projectDir: dir }, flags: { check: true, range }, logger: { info() {}, warn() {}, error() {} } });
    expect((await check()).ok).toBe(false);
    await saveVerdict(dir, git("diff", range), approved);
    expect((await check()).ok).toBe(true);
  });

  it.each([true, false])("scans binary-attributed merge content only when manually added: %s", async (manual) => {
    const value = ["gh", "p_", "A1b2".repeat(9)].join("");
    git("checkout", "-qb", "feature");
    commit({ "CHANGELOG.md": "MARKER_BRANCH\n" }, "feature");
    git("checkout", "-q", "main");
    const base = commit({ ".gitattributes": "*.dat binary\n", "CHANGELOG.md": "MARKER_BASE\n", "keys.dat": manual ? "MARKER_BASE_DATA\n" : `MARKER_VALUE=${value}\n` }, "base");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write("CHANGELOG.md", "MARKER_RESOLVED\n");
    if (manual) write("keys.dat", `MARKER_VALUE=${value}\n`);
    git("add", "CHANGELOG.md", "keys.dat");
    git("commit", "-qm", "resolve merge");
    const oid = git("rev-parse", "HEAD").trim();
    seedRagLedger(dir, ["CHANGELOG.md", "keys.dat"]);
    const messages = [];
    const result = await reviewGateCommand({ config: { projectDir: dir }, flags: { range: `${oid}^..${oid}` }, logger: { info: (...args) => messages.push(args.join(" ")), warn: (...args) => messages.push(args.join(" ")), error: (...args) => messages.push(args.join(" ")) } });
    if (manual) {
      expect(result).toMatchObject({ verdict: "rejected", reviewer: "privacy" });
      expect(reviewer).not.toHaveBeenCalled();
      expect(JSON.stringify({ result, messages })).not.toContain(value);
    } else {
      expect(result.verdict).toBe("approved");
      expect(reviewer).toHaveBeenCalledTimes(1);
    }
  });

  it("follows a contract test changed by a range-approved base merge", async () => {
    const test = "tests/contract.test.js";
    const original = "MARKER_INITIAL\n";
    commit({ [test]: original }, "prepare test");
    git("checkout", "-qb", "feature");
    commit({ [test]: "MARKER_BRANCH\n" }, "branch test");
    const recorded = createHash("sha256").update("MARKER_BRANCH\n").digest("hex");
    write(".karajan/harness/test-contract/HU-7.json", JSON.stringify({ card: "HU-7", files: [{ path: test, sha256: recorded }] }));
    git("checkout", "-q", "main");
    const base = commit({ [test]: "MARKER_BASE\n" }, "base test");
    git("update-ref", "refs/remotes/origin/main", base);
    git("checkout", "-q", "feature");
    try { git("merge", "--no-commit", "--no-ff", "main"); } catch {}
    write(test, "MARKER_RESOLVED\n");
    git("add", test);
    git("commit", "-qm", "resolve test");
    const oid = git("rev-parse", "HEAD").trim();
    seedRagLedger(dir, [test]);
    expect((await run(`${oid}^..${oid}`)).verdict).toBe("approved");
    const verdict = await loadVerdict(dir, diffHash(git("diff", `${oid}^..${oid}`)));
    expect(verdict.range.base).toBe("main");
    expect(verdict.range.baseline).toBeTruthy();
    expect(await followMergedContract(dir, "HU-7", { base: "main", logger: { info() {} } })).toEqual([test]);
    const contract = JSON.parse(fs.readFileSync(path.join(dir, ".karajan/harness/test-contract/HU-7.json"), "utf8"));
    expect(contract.files[0].sha256).toBe(createHash("sha256").update("MARKER_RESOLVED\n").digest("hex"));
  });
  it.each([false, true])("uses release rules and Sonar layout for a range, merging release: %s", async (merging) => {
    commit({ ".karajan/review-rules.md": "MARKER_MAIN_RULES\n", "sonar-project.properties": "sonar.exclusions=src/main-only.js\n" }, "main rules");
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    git("checkout", "-qb", "release");
    const release = commit({ ".karajan/review-rules.md": "MARKER_RELEASE_RULES\n", "sonar-project.properties": "sonar.exclusions=src/release-only.js\n" }, "release rules");
    git("update-ref", "refs/remotes/origin/release", release);
    git("checkout", "-qb", "feature", "main");
    const from = commit({ "src/main-only.js": "const MARKER_SOURCE = 1;\n" }, "feature");
    if (merging) git("merge", "--no-ff", "-qm", "merge release", "release");
    const tip = commit({ "src/main-only.js": "const MARKER_SOURCE = 2;\n" }, "change");
    seedRagLedger(dir, ["src/main-only.js", ".karajan/review-rules.md", "sonar-project.properties"]);
    const flags = { range: `${from}..${tip}`, base: "release" };
    const config = { projectDir: dir };
    const logger = { info() {}, warn() {}, error() {} };
    expect((await reviewGateCommand({ config, flags, logger })).verdict).toBe("approved");
    expect(reviewer.mock.calls[0][0].projectRules?.text).toContain("MARKER_RELEASE_RULES");
    expect(reviewer.mock.calls[0][0].projectRules?.text).not.toContain("MARKER_MAIN_RULES");
    expect(sonar.mock.calls[0][0].layout.exclusions).toEqual(["src/release-only.js"]);
    const diff = git("diff", flags.range);
    const verdict = await loadVerdict(dir, diffHash(diff));
    await saveVerdict(dir, diff, { ...verdict, sonar: { ran: true, covered: [], uncovered: ["src/main-only.js"] } });
    expect((await reviewGateCommand({ config, flags: { ...flags, check: true }, logger })).ok).toBe(false);
  });

});
