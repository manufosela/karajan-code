import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hookBody } from "../../src/harden/hook-templates.js";
import { rootLintSteps, rootTestSteps, toolStep } from "../../src/harden/root-steps.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const log = (who) => `echo ${who} >> "$KJ_LOG"`;
const TWO_ROOTS = {
  roots: [
    { dir: ".", language: "typescript", lint: log("root"), format: log("root-fmt"), test: log("root-test") },
    { dir: "apps/mobile", language: "python", lint: log('mobile "$PWD"'), test: log("mobile-test") },
    { dir: "android", language: "gradle" },
  ],
};

describe("HU-4036: a single root renders the hooks of today", () => {
  const py = { lint: "ruff check .", format: "ruff format --check .", test: "pytest" };
  it.each([
    ["pre-commit", py, "5f3c9efdbf947f82c7f1268f37f85de9b42d715cef834276d81eb3e9ba93a494"],
    ["pre-push", py, "3c366e5f3b8d995e4be924ef0c13eb7e6f5c65613d09d683bee8ac860c16a13c"],
    ["pre-push", { testSkippedByCi: true }, "320dfcf75fc9ccf6b1b17e36b2f628bfea3830a32bb7a62f23fa195f7409b5e0"],
  ])("%s %j is byte-identical", (hook, cmds, golden) => expect(sha(hookBody(hook, cmds, { baseBranch: "main" }))).toBe(golden));
  it("pre-commit predating 5.62.0 retains 5.61.0's bytes", () => {
    expect(sha(hookBody("pre-commit", py, { baseBranch: "main", predates: "5.62.0" }))).toBe("09251cdd0865b6edba489165dfeb445f91bd5e555d2a88a84d59a1d7caa2fd9c");
  });
  it.each([
    [py, "0c0812db29f3a76bdbfe0f4f727b4e9daa47f4bd027fa1f966625d7e67fa157e"],
    [{ testSkippedByCi: true }, "537828f356c2032e1443ea42a20187240c65fd263e48a48c1d98b554c42d4c2c"],
  ])("pre-push %j predating 5.62.3 retains its previous bytes", (cmds, golden) => {
    expect(sha(hookBody("pre-push", cmds, { baseBranch: "main", predates: "5.62.3" }))).toBe(golden);
  });
  it.each([
    ["pre-commit", py, "dd95c78fa789fde0912bafb43f2e9622bf26f853df7745185662f020824c6862"],
    ["pre-push", py, "68d6c91e015c7a0495deb3959bc9995afa38b281b9bf6a035ce52227183d95b0"],
    ["pre-push", { testSkippedByCi: true }, "e00817240d78e9d98f2077ccbd6456f54e85179d65c53779c762246efece374a"],
  ])("%s %j predating 5.61.0 retains its previous bytes", (hook, cmds, golden) => {
    expect(sha(hookBody(hook, cmds, { baseBranch: "main", predates: "5.61.0" }))).toBe(golden);
  });
  // HU-5296 (ADR 0069): each older pre-commit as that kj renders it (git show v5.53.0 / v5.54.0 / v5.58.0;
  // 5.55.0 kept 5.54.0's).
  it.each([
    ["5.54.0", "5.53.0", "94fecb977232c6edafcbeb9ae83abee6d98a17caad0f273d2e7858fa9ac0103b"],
    ["5.56.0", "5.54.0", "7373ef449fab0d2141ff810fc3f36f89f2ea95c24377003eb1b83c26f6291fea"],
    ["5.59.0", "5.58.0", "74eb39c26a04eaa0a20bbbb60761223c42b2f2c15a42ce9ad00990ac4293bdd2"],
  ])("the pre-commit that predates kj %s is kj %s's", (predates, _, golden) => expect(sha(hookBody("pre-commit", py, { baseBranch: "main", predates }))).toBe(golden));
});

describe("HU-4036: the rendered steps of a multi-root repo", () => {
  it("each root is guarded by its own paths, runs from its dir, and says when it has no commands", () => {
    const body = hookBody("pre-commit", TWO_ROOTS);
    expect(body).toContain("if kj_staged_touches ':(literal).' ':(exclude,literal)apps/mobile' ':(exclude,literal)android'; then");
    expect(body).toContain("if kj_staged_touches ':(literal)apps/mobile'; then\n  (\n    cd 'apps/mobile'");
    expect(body).toContain("# android (gradle): no lint/format command for this stack root");
    expect(hookBody("pre-push", TWO_ROOTS)).toContain("# android (gradle): no test command for this stack root");
  });

  it("a pinned step replaces the per-root steps of its kind", () => {
    const body = hookBody("pre-commit", { lint: "my-lint", ...TWO_ROOTS });
    expect(body).toContain("my-lint || kj_check_failed 'lint failed'");
    expect(body).not.toContain("echo mobile ");
    expect(body).toContain(log("root-fmt"));
    expect(hookBody("pre-push", { test: "my-test", ...TWO_ROOTS })).not.toContain(log("mobile-test"));
  });

  it("CI running the tests drops them for the whole repo", () => {
    const roots = TWO_ROOTS.roots.map((r) => ({ ...r, test: undefined }));
    expect(hookBody("pre-push", { roots, testSkippedByCi: true })).toContain("# Tests run in CI on each PR, not on push.");
  });
});

describe("HU-4036: the generated steps against a real repo", () => {
  let repo;
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const stage = (...rels) => {
    for (const rel of rels) {
      mkdirSync(join(repo, rel, ".."), { recursive: true });
      writeFileSync(join(repo, rel), rel);
    }
    git("add", "-A");
  };
  const run = (lines, env = {}) => {
    const out = join(repo, ".kjlog");
    execFileSync("sh", ["-c", ["set -e", ...lines].join("\n")], { cwd: repo, env: { ...process.env, KJ_LOG: out, ...env } });
    return existsSync(out) ? readFileSync(out, "utf8").trim().split("\n") : [];
  };
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "kj-roots-"));
    git("init", "-q", "-b", "main");
    stage("README.md", "apps/mobile/x.py", "android/a.kt");
    git("commit", "-qm", "base");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("a change staged only under apps/mobile runs only its step, from its dir", () => {
    stage("apps/mobile/with space.py");
    expect(run(rootLintSteps(TWO_ROOTS))).toEqual([`mobile ${repo}/apps/mobile`]);
  });

  it("a change staged only at the root runs only the root's steps", () => {
    stage("src/a b.ts");
    expect(run(rootLintSteps(TWO_ROOTS))).toEqual(["root", "root-fmt"]);
  });

  it("pre-push tests only the roots its new commits touch", () => {
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    stage("apps/mobile/y.py");
    git("commit", "-qm", "mobile");
    const refs = `refs/heads/main ${git("rev-parse", "HEAD")} refs/heads/main ${git("rev-parse", "HEAD~1")}`;
    expect(run(['kj_push_refs="$REFS"', ...rootTestSteps(TWO_ROOTS)], { REFS: refs })).toEqual(["mobile-test"]);
  });
});

describe("toolStep refuseMissing text", () => {
  it("HU-5886: escapes the apostrophe of the refusal for single-quoted shell", () => {
    const lines = toolStep("lint", "go vet ./...", "lint failed", { refuseMissing: true });
    expect(lines[3]).toContain(String.raw`the project'\''s dependency install`);
  });
});
