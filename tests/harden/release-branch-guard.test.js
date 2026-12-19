// HU-5853 (#5853): the pre-commit refuses a direct commit on the base branch AND on the release
// branches (main, master, the remote's default branch), so a git-flow repo with base `develop`
// keeps `master` protected after kj harden regenerates the hooks.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hookBody, SHEBANG } from "../../src/harden/hook-templates.js";

let dir;
const git = (...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });

/** The guard block only: it is emitted first, so slice up to the lint section. */
function installGuard(options) {
  const all = hookBody("pre-commit", {}, { baseBranch: "develop", ...options }).split("\n");
  const guard = all.slice(0, all.findIndex((l) => l.startsWith("# Lint")));
  mkdirSync(join(dir, ".karajan", "hooks"), { recursive: true });
  writeFileSync(join(dir, ".karajan", "hooks", "pre-commit"), `${SHEBANG}\n${guard.join("\n")}\n`, { mode: 0o755 });
  git("config", "core.hooksPath", ".karajan/hooks");
}

function tryCommit(msg) {
  writeFileSync(join(dir, "f.js"), `// ${msg}\n`);
  git("add", "f.js");
  return spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-m", msg], { cwd: dir, encoding: "utf8" });
}

const onBranch = (branch) => git("checkout", "-q", "-B", branch);
const output = (res) => `${res.stdout}${res.stderr}`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-rbg-"));
  git("init", "-q", "-b", "develop");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pre-commit release-branch guard (real sh + git)", () => {
  beforeEach(() => {
    installGuard({});
    expect(tryCommit("chore: bootstrap").status).toBe(0);
  });

  it.each(["develop", "master", "main"])("refuses a direct commit on %s and names it", (branch) => {
    onBranch(branch);
    const res = tryCommit(`feat: on ${branch}`);
    expect(res.status).not.toBe(0);
    expect(output(res)).toContain(`direct commits on ${branch} are not allowed`);
  });

  it("lets a commit on a feature branch through", () => {
    onBranch("feat/x");
    expect(tryCommit("feat: on branch").status).toBe(0);
  });

  it("refuses the remote's default branch, read when the hook runs", () => {
    onBranch("trunk");
    expect(tryCommit("feat: before origin/HEAD").status).toBe(0);
    git("update-ref", "refs/remotes/origin/trunk", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    const res = tryCommit("feat: on trunk");
    expect(res.status).not.toBe(0);
    expect(output(res)).toContain("direct commits on trunk are not allowed");
  });

  it("refuses the remote's default branch when a local branch is literally named origin/<it>", () => {
    onBranch("trunk");
    expect(tryCommit("feat: before origin/HEAD").status).toBe(0);
    git("update-ref", "refs/remotes/origin/trunk", "HEAD");
    git("branch", "origin/trunk");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    const res = tryCommit("feat: on trunk");
    expect(res.status).not.toBe(0);
    expect(output(res)).toContain("direct commits on trunk are not allowed");
  });
});

describe("pre-commit release-branch guard: bootstrap and older seals", () => {
  it("lets the bootstrap commit through on a protected branch (no HEAD yet)", () => {
    onBranch("master");
    installGuard({});
    expect(tryCommit("chore: bootstrap").status).toBe(0);
  });

  it("single-quotes the base branch, so a ref name with $ or ' stays literal", () => {
    expect(hookBody("pre-commit", {}, { baseBranch: "rel$x'y" })).toContain(String.raw`for kj_protected in 'rel$x'\''y' main master`);
  });

  it("escapes every ' of the base branch and renders the loop line byte for byte", () => {
    const lines = hookBody("pre-commit", {}, { baseBranch: "a'b'c" }).split("\n");
    expect(lines).toContain(String.raw`  for kj_protected in 'a'\''b'\''c' main master "$kj_default"; do`);
  });

  it("a pre-commit that predates kj 5.59.0 keeps the single-branch guard", () => {
    const old = hookBody("pre-commit", {}, { baseBranch: "develop", predates: "5.59.0" });
    expect(old).toContain('if [ "$current_branch" = "develop" ]; then');
    expect(old).not.toContain("refs/remotes/origin/HEAD");
    installGuard({ predates: "5.59.0" });
    expect(tryCommit("chore: bootstrap").status).toBe(0);
    onBranch("master");
    expect(tryCommit("feat: on master").status).toBe(0);
  });
});
