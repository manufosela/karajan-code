// HU-5961: without kj on PATH, the generated pre-commit warns before 2027-01-11 that commits
// without kj will be refused from that date, and refuses from 2027-01-11 onward whenever it
// reaches a committed review gate or a staged kj.config.yml. Pre-5.59.0 renders stay byte-identical.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderCanonicalHook } from "../../src/harden/harden-engine.js";
import { hookBody } from "../../src/harden/hook-templates.js";
import { datePath, fakeKjPath, SYSTEM_PATH } from "./_fake-kj.js";

const INSTALL_HOW = /(?:karajancode\.com\/docs\/getting-started\/installation|npm\s+(?:i|install)\s+(?:-g|--global)\s+(?:@karajan-family\/code|karajan-code))/i;
const WILL_REFUSE = /(?:refus|reject|block|fail|requir)/i;
const KJ_REQUIRED = /(?:\bkj\b[\s\S]*requir|requir[\s\S]*\bkj\b)/i;

const PY = { lint: "ruff check .", format: "ruff format --check .", test: "pytest" };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

let repo;

const git = (...args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd: repo });

const pinnedDate = (isoTimestamp, basePath = SYSTEM_PATH) => datePath(repo, isoTimestamp, basePath);

const brokenDatePath = (script, basePath = SYSTEM_PATH) => {
  const bin = fs.mkdtempSync(path.join(repo, "bin-bad-date-"));
  fs.writeFileSync(path.join(bin, "date"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return `${bin}:${basePath}`;
};

const installPreCommit = (generation = {}) => {
  const hooksDir = path.join(repo, ".karajan", "hooks");
  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(path.join(hooksDir, "pre-commit"), renderCanonicalHook("pre-commit", generation), { mode: 0o755 });
  git("config", "core.hooksPath", ".karajan/hooks");
};

const stage = (relPath, text = "// change\n") => {
  fs.mkdirSync(path.dirname(path.join(repo, relPath)), { recursive: true });
  fs.writeFileSync(path.join(repo, relPath), text);
  git("add", "-f", relPath);
};

const commit = (pathEnv, message = "chore: test") => {
  const res = spawnSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-m", message],
    { cwd: repo, encoding: "utf8", env: { PATH: pathEnv, HOME: repo, GIT_CONFIG_GLOBAL: "/dev/null", TZ: "UTC" } },
  );
  return { status: res.status, out: `${res.stdout}${res.stderr}` };
};

const headCount = () => {
  const res = spawnSync("git", ["rev-list", "--count", "HEAD"], { cwd: repo, encoding: "utf8" });
  return res.status === 0 ? Number(res.stdout.trim()) : 0;
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "kj-required-"));
  git("init", "-q", "-b", "main", "--template=");
  installPreCommit();
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("pre-commit without kj before 2027-01-11", () => {
  it.each(["2026-12-22T12:00:00Z", "2027-01-10T23:59:59Z"])(
    "on %s, skips a committed review gate with cutover date and install notice, and lets the commit through",
    (now) => {
      stage(".karajan/review-gate", "");
      git("commit", "-q", "--no-verify", "-m", "chore: gate");
      stage("f.js");
      const res = commit(pinnedDate(now));
      expect(res.status).toBe(0);
      expect(headCount()).toBe(2);
      expect(res.out).toMatch(/skipped/i);
      expect(res.out).toContain("2027-01-11");
      expect(res.out).toMatch(WILL_REFUSE);
      expect(res.out).toMatch(INSTALL_HOW);
    },
  );

  it.each(["2026-12-22T12:00:00Z", "2027-01-10T23:59:59Z"])(
    "on %s, skips the secret check of a staged kj.config.yml with cutover date and install notice, and lets the commit through",
    (now) => {
      stage(".karajan/kj.config.yml", "sonarqube:\n  host: http://localhost:9000\n");
      const res = commit(pinnedDate(now));
      expect(res.status).toBe(0);
      expect(headCount()).toBe(1);
      expect(res.out).toMatch(/skipped/i);
      expect(res.out).toContain("2027-01-11");
      expect(res.out).toMatch(WILL_REFUSE);
      expect(res.out).toMatch(INSTALL_HOW);
    },
  );
});

describe("pre-commit without kj on or after 2027-01-11", () => {
  it.each(["2027-01-11T00:00:00Z", "2027-02-01T12:00:00Z"])(
    "on %s, refuses a committed review gate saying kj is required and how to install it",
    (now) => {
      stage(".karajan/review-gate", "");
      git("commit", "-q", "--no-verify", "-m", "chore: gate");
      stage("f.js");
      const res = commit(pinnedDate(now));
      expect(res.status).not.toBe(0);
      expect(headCount()).toBe(1);
      expect(res.out).toMatch(KJ_REQUIRED);
      expect(res.out).toMatch(INSTALL_HOW);
      expect(res.out).not.toMatch(/\bskipped\b/i);
    },
  );

  it.each(["2027-01-11T00:00:00Z", "2027-02-01T12:00:00Z"])(
    "on %s, refuses a staged kj.config.yml saying kj is required and how to install it",
    (now) => {
      stage(".karajan/kj.config.yml", "sonarqube:\n  host: http://localhost:9000\n");
      const res = commit(pinnedDate(now));
      expect(res.status).not.toBe(0);
      expect(headCount()).toBe(0);
      expect(res.out).toMatch(KJ_REQUIRED);
      expect(res.out).toMatch(INSTALL_HOW);
      expect(res.out).not.toMatch(/\bskipped\b/i);
    },
  );
});

describe("pre-commit with kj on PATH or without gated triggers behaves as before on any date", () => {
  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s without kj, a repo with no committed review gate and no staged kj.config.yml commits cleanly",
    (now) => {
      stage("f.js");
      const res = commit(pinnedDate(now));
      expect(res.status).toBe(0);
      expect(headCount()).toBe(1);
      expect(res.out).not.toContain("2027-01-11");
      expect(res.out).not.toMatch(KJ_REQUIRED);
    },
  );

  it("on 2027-01-11 without kj, the bootstrap commit introducing .karajan/review-gate still goes through", () => {
    stage(".karajan/review-gate", "");
    const res = commit(pinnedDate("2027-01-11T00:00:00Z"));
    expect(res.status).toBe(0);
    expect(headCount()).toBe(1);
  });

  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s with kj on PATH, a committed review gate delegates to kj as before",
    (now) => {
      stage(".karajan/review-gate", "");
      git("commit", "-q", "--no-verify", "-m", "chore: gate");
      stage("f.js");
      const failRes = commit(fakeKjPath(repo, { exitCode: 1, says: "kj: no approved cross-AI verdict", basePath: pinnedDate(now) }));
      expect(failRes.status).not.toBe(0);
      expect(failRes.out).toContain("no approved cross-AI verdict");
      expect(failRes.out).not.toMatch(KJ_REQUIRED);
      const okRes = commit(fakeKjPath(repo, { exitCode: 0, basePath: pinnedDate(now) }));
      expect(okRes.status).toBe(0);
      expect(headCount()).toBe(2);
      expect(okRes.out).not.toContain("2027-01-11");
      expect(okRes.out).not.toMatch(KJ_REQUIRED);
    },
  );

  it.each(["2026-12-22T12:00:00Z", "2027-01-11T00:00:00Z", "2027-06-01T12:00:00Z"])(
    "on %s with kj on PATH, a staged kj.config.yml delegates to kj as before",
    (now) => {
      stage(".karajan/kj.config.yml", "sonarqube:\n  host: http://localhost:9000\n");
      const failRes = commit(fakeKjPath(repo, { exitCode: 1, basePath: pinnedDate(now) }));
      expect(failRes.status).not.toBe(0);
      expect(failRes.out).toMatch(/keep tokens and passwords out/);
      expect(failRes.out).not.toMatch(KJ_REQUIRED);
      const okRes = commit(fakeKjPath(repo, { exitCode: 0, basePath: pinnedDate(now) }));
      expect(okRes.status).toBe(0);
      expect(headCount()).toBe(1);
      expect(okRes.out).not.toContain("2027-01-11");
      expect(okRes.out).not.toMatch(KJ_REQUIRED);
    },
  );
});

describe("pre-commit rendered as a kj before 5.59.0 stays byte for byte the same", () => {
  it("keeps the exact pre-5.59.0 digests for hookBody and renderCanonicalHook", () => {
    expect(sha256(hookBody("pre-commit", {}, { predates: "5.59.0" }))).toBe("6fa6cdf73dbe024f68b4443d420a108f14689fd2215870e90484e7ef48587b79");
    expect(sha256(renderCanonicalHook("pre-commit", { previousTemplate: { "pre-commit": "5.59.0" } }))).toBe("4d9b4eb3ff156b7629b6e969cba0d9951f7b7c8ea738f8817d6e9ba02193bab3");
    expect(sha256(hookBody("pre-commit", PY, { baseBranch: "main", predates: "5.59.0" }))).toBe("74eb39c26a04eaa0a20bbbb60761223c42b2f2c15a42ce9ad00990ac4293bdd2");
    expect(sha256(hookBody("pre-commit", PY, { baseBranch: "main", predates: "5.56.0" }))).toBe("7373ef449fab0d2141ff810fc3f36f89f2ea95c24377003eb1b83c26f6291fea");
    expect(sha256(hookBody("pre-commit", PY, { baseBranch: "main", predates: "5.54.0" }))).toBe("94fecb977232c6edafcbeb9ae83abee6d98a17caad0f273d2e7858fa9ac0103b");
  });

  it("keeps skipping without refusing on 2027-01-11 when rendered as predating 5.59.0", () => {
    installPreCommit({ previousTemplate: { "pre-commit": "5.59.0" } });
    stage(".karajan/review-gate", "");
    git("commit", "-q", "--no-verify", "-m", "chore: gate");
    stage(".karajan/kj.config.yml", "sonarqube:\n  host: http://localhost:9000\n");
    stage("f.js");
    const res = commit(pinnedDate("2027-01-11T00:00:00Z"));
    expect(res.status).toBe(0);
    expect(headCount()).toBe(2);
    expect(res.out).not.toContain("2027-01-11");
    expect(res.out).toContain("kj harden: secret check of .karajan/kj.config.yml skipped, kj is not installed");
    expect(res.out).toContain("kj: review gate skipped, kj is not installed (karajancode.com/docs/getting-started/installation)");
  });
});

describe("pre-commit without kj fails closed when date cannot be read", () => {
  const BROKEN_DATES = [
    ["exits 1 printing nothing", "exit 1"],
    ["exits 0 printing nothing", "exit 0"],
    ["prints text that is not a number", "echo 'not-a-number'\nexit 0"],
  ];

  it.each(BROKEN_DATES)(
    "when date %s, refuses a committed review gate saying kj is required and how to install it",
    (_label, script) => {
      stage(".karajan/review-gate", "");
      git("commit", "-q", "--no-verify", "-m", "chore: gate");
      stage("f.js");
      const res = commit(brokenDatePath(script));
      expect(res.status).not.toBe(0);
      expect(headCount()).toBe(1);
      expect(res.out).toMatch(KJ_REQUIRED);
      expect(res.out).toMatch(INSTALL_HOW);
      expect(res.out).not.toMatch(/\bskipped\b/i);
    },
  );

  it.each(BROKEN_DATES)(
    "when date %s, refuses a staged kj.config.yml saying kj is required and how to install it",
    (_label, script) => {
      stage(".karajan/kj.config.yml", "sonarqube:\n  host: http://localhost:9000\n");
      const res = commit(brokenDatePath(script));
      expect(res.status).not.toBe(0);
      expect(headCount()).toBe(0);
      expect(res.out).toMatch(KJ_REQUIRED);
      expect(res.out).toMatch(INSTALL_HOW);
      expect(res.out).not.toMatch(/\bskipped\b/i);
    },
  );
});
