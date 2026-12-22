// HU-5933 (ADR 0090): one task is one PR; CI measures size per commit (200 net code lines,
// 400 net test lines), so a multi-commit PR passes whatever its total and an oversized commit fails.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { perCommitSize, prSizeCommand } from "../../src/commands/pr-size.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const KJ = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const codeLines = (n, tag = "A") =>
  `${Array.from({ length: n }, (_, i) => `const MARKER_CODE_${tag}_${i} = ${i};`).join("\n")}\n`;
const testLines = (n, tag = "A") =>
  `${Array.from({ length: n }, (_, i) => `const MARKER_TEST_${tag}_${i} = ${i};`).join("\n")}\n`;

const writeAt = (root, rel, content) => {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};

describe("kj pr-size per-commit CI measurement (HU-5933, ADR 0090)", () => {
  let dir;
  let home;

  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: isolatedGitEnv() });

  const commitFiles = (files, msg) => {
    for (const [rel, content] of Object.entries(files)) writeAt(dir, rel, content);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg);
  };

  const runKj = (...args) => {
    const res = spawnSync(process.execPath, [KJ, "pr-size", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, KARAJAN_HOME: home, KJ_NO_UPDATE_CHECK: "1" },
    });
    return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
  };

  const runCmd = async (flags) => {
    const logs = [];
    const logger = { info: (l) => logs.push(l), warn: (l) => logs.push(l), error: (l) => logs.push(l) };
    const res = await prSizeCommand({ config: { projectDir: dir }, flags, logger });
    return { res, out: logs.join("\n") };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kj-prsize-commit-"));
    home = mkdtempSync(join(tmpdir(), "kj-prsize-commit-home-"));
    git("init", "-q", "-b", "main");
    commitFiles({ "seed.js": "const MARKER_SEED = 0;\n" }, "init");
    git("checkout", "-q", "-b", "feat/hu-5933");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("passes whatever the PR total when every commit is within 200 net code and 400 net test lines", () => {
    // 11 commits × (200 code + 380 tests) = 2200 code and 4180 tests total — over both 200/400 and 2000/4000.
    for (let i = 1; i <= 11; i++) {
      commitFiles(
        {
          [`src/part-${i}.js`]: codeLines(200, `P${i}`),
          [`tests/part-${i}.test.js`]: testLines(380, `P${i}`),
        },
        `feat: part ${i}`,
      );
    }

    const res = runKj("--base", "main", "--limit", "200", "--json");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.over).toBe(false);
    expect(data.overCode).toBe(false);
    expect(data.overTests).toBe(false);
    expect(data.limit).toBe(200);
    expect(data.testLimit).toBe(400);
    expect(typeof data.codeNet).toBe("number");
    expect(typeof data.testNet).toBe("number");
  }, 70_000);

  it("fails when a single commit exceeds 200 net code lines, even when a later commit brings the PR total under 200", async () => {
    commitFiles({ "src/a.js": codeLines(100, "A") }, "feat: part a");
    commitFiles({ "src/b.js": codeLines(201, "B") }, "feat: oversized part b");
    commitFiles({ "src/b.js": codeLines(51, "B") }, "refactor: trim part b");

    const res = runKj("--base", "main", "--limit", "200", "--json");
    expect(res.status).toBe(1);
    const data = JSON.parse(res.stdout);
    expect(data.over).toBe(true);
    expect(data.overCode).toBe(true);
    expect(data.overTests).toBe(false);

    const { res: cmdRes, out } = await runCmd({ base: "main", limit: "200" });
    expect(cmdRes.over).toBe(true);
    expect(cmdRes.overCode).toBe(true);
    expect(out).not.toContain("large-pr-justified");
  }, 70_000);

  it("fails when a single commit exceeds 400 net test lines, even when a later commit brings the PR total under 400", () => {
    commitFiles({ "src/a.js": codeLines(40, "A"), "tests/a.test.js": testLines(300, "A") }, "feat: part a");
    commitFiles({ "src/b.js": codeLines(20, "B"), "tests/b.test.js": testLines(401, "B") }, "test: oversized tests");
    commitFiles({ "tests/b.test.js": testLines(51, "B") }, "refactor: trim tests");

    const res = runKj("--base", "main", "--limit", "200", "--json");
    expect(res.status).toBe(1);
    const data = JSON.parse(res.stdout);
    expect(data.over).toBe(true);
    expect(data.overCode).toBe(false);
    expect(data.overTests).toBe(true);
  }, 70_000);

  it("applies custom --limit and --test-limit per commit rather than to the PR total", async () => {
    commitFiles({ "src/a.js": codeLines(8, "A"), "tests/a.test.js": testLines(12, "A") }, "feat: part a");
    commitFiles({ "src/b.js": codeLines(8, "B"), "tests/b.test.js": testLines(12, "B") }, "feat: part b");

    const within = await runCmd({ base: "main", limit: "10", testLimit: "15" });
    expect(within.res.over).toBe(false);
    expect(within.res.overCode).toBe(false);
    expect(within.res.overTests).toBe(false);

    commitFiles({ "src/c.js": codeLines(11, "C") }, "feat: oversized part c");
    const over = await runCmd({ base: "main", limit: "10", testLimit: "15" });
    expect(over.res.over).toBe(true);
    expect(over.res.overCode).toBe(true);
    expect(over.res.overTests).toBe(false);
  });

  it("does not count commits brought in by a clean merge from the base branch against the PR", async () => {
    git("checkout", "-q", "main");
    commitFiles({ "src/upstream.js": codeLines(500, "UP") }, "feat: upstream commit");
    git("checkout", "-q", "feat/hu-5933");
    commitFiles({ "src/a.js": codeLines(120, "A") }, "feat: part a");
    commitFiles({ "src/b.js": codeLines(150, "B") }, "feat: part b");
    git("-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "main");

    const { res } = await runCmd({ base: "main", limit: "200" });
    expect(res.codeNet).toBe(150);
    expect(res.over).toBe(false);
    expect(res.overCode).toBe(false);
    expect(res.overTests).toBe(false);
  });

  it("measures manual lines added by a merge commit over the automatic merge of its parents", async () => {
    git("checkout", "-q", "main");
    commitFiles({ "src/upstream.js": codeLines(500, "UP") }, "feat: upstream commit");
    git("checkout", "-q", "feat/hu-5933");
    commitFiles({ "src/a.js": codeLines(40, "A") }, "feat: part a");
    git("-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "main");
    writeAt(dir, "src/merged-extra.js", codeLines(300, "MERGE"));
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--amend", "-q", "--no-edit");

    const { res } = await runCmd({ base: "main", limit: "200" });
    expect(res.codeNet).toBe(300);
    expect(res.over).toBe(true);
    expect(res.overCode).toBe(true);
    expect(res.overTests).toBe(false);
  });

  it("classifies each historical commit with its own .gitattributes rather than a later commit's", async () => {
    commitFiles({ "src/generated.js": codeLines(300, "GEN") }, "feat: oversized code before gitattributes");
    commitFiles({ ".gitattributes": "src/generated.js linguist-generated\n" }, "chore: mark generated later");

    const { res } = await runCmd({ base: "main", limit: "200" });
    expect(res.codeNet).toBe(300);
    expect(res.over).toBe(true);
    expect(res.overCode).toBe(true);
    expect(res.overTests).toBe(false);
  });

  it("exempts a file when the same commit adds the file and its linguist-generated mark together", async () => {
    commitFiles(
      {
        "src/generated.js": codeLines(300, "GEN"),
        ".gitattributes": "src/generated.js linguist-generated\n",
      },
      "feat: add generated file with mark",
    );

    const { res } = await runCmd({ base: "main", limit: "200" });
    expect(res.codeNet).toBe(1);
    expect(res.exempt).toBe(300);
    expect(res.over).toBe(false);
    expect(res.overCode).toBe(false);
    expect(res.overTests).toBe(false);
  });

  it("keeps using the working tree's .gitattributes for uncommitted changes", async () => {
    commitFiles({ "src/a.js": codeLines(10, "A") }, "feat: small commit");
    writeAt(dir, ".gitattributes", "src/generated.js linguist-generated\n");
    writeAt(dir, "src/generated.js", codeLines(300, "GEN"));

    const { res } = await runCmd({ base: "main", limit: "200" });
    expect(res.codeNet).toBe(10);
    expect(res.exempt).toBe(300);
    expect(res.over).toBe(false);
    expect(res.overCode).toBe(false);
    expect(res.overTests).toBe(false);
  });

  it("ignores commits already on the base branch across criss-cross merges", async () => {
    const repo = mkdtempSync(join(tmpdir(), "kj-prsize-crisscross-"));
    try {
      const gitAt = (date, ...args) =>
        execFileSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          env: { ...isolatedGitEnv(), GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        });
      const commitAt = (date, files, msg) => {
        for (const [rel, content] of Object.entries(files)) writeAt(repo, rel, content);
        gitAt(date, "add", "-A");
        gitAt(date, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", msg);
        return gitAt(date, "rev-parse", "HEAD").trim();
      };

      const d1 = "2025-01-01T00:00:01Z";
      const d2 = "2025-01-01T00:00:02Z";
      const d3 = "2025-01-01T00:00:03Z";
      const d4 = "2025-01-01T00:00:04Z";
      const d5 = "2025-01-01T00:00:05Z";
      const d6 = "2025-01-01T00:00:06Z";

      gitAt(d1, "init", "-q", "-b", "main");
      commitAt(d1, { "seed.js": "const MARKER_START = 0;\n" }, "start");
      gitAt(d1, "branch", "feature");

      const m1 = commitAt(d2, { "src/w.js": codeLines(600, "W") }, "feat: upstream M1");

      gitAt(d3, "checkout", "-q", "feature");
      const f1 = commitAt(d3, { "src/b.js": codeLines(30, "B") }, "feat: branch F1");

      gitAt(d4, "checkout", "-q", "main");
      gitAt(d4, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", f1);

      gitAt(d5, "checkout", "-q", "feature");
      gitAt(d5, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", m1);

      commitAt(d6, { "src/c.js": codeLines(7, "C") }, "feat: branch C");

      const direct = await perCommitSize({ projectDir: repo, base: "main" });
      expect(direct.codeNet).toBe(7);
      expect(direct.commits).toBe(2);

      const cli = spawnSync(process.execPath, [KJ, "pr-size", "--base", "main", "--limit", "200", "--json"], {
        cwd: repo,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, KARAJAN_HOME: home, KJ_NO_UPDATE_CHECK: "1" },
      });
      expect(cli.status).toBe(0);
      const data = JSON.parse(cli.stdout);
      expect(data.codeNet).toBe(7);
      expect(data.commits).toBe(2);
      expect(data.over).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 70_000);

  it("measures a commit that renames a file larger than 1 MiB across budget categories", async () => {
    git("checkout", "-q", "main");
    const pad = "x".repeat(16_500);
    const bigContent = `${Array.from({ length: 100 }, (_, i) => `const MARKER_BIG_${i} = "${pad}";`).join("\n")}\n`;
    commitFiles({ "tests/big.test.js": bigContent }, "test: add large test file");
    git("checkout", "-q", "-B", "feat/hu-5933", "main");
    mkdirSync(join(dir, "src"), { recursive: true });
    git("mv", "tests/big.test.js", "src/big.js");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "refactor: move large file to src");

    const result = await perCommitSize({ projectDir: dir, base: "main" });
    expect(result.codeNet).toBe(100);
    expect(result.commits).toBe(1);
  });
});
