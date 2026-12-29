// KJC-TSK-0910: el tamano de la rama se mide mientras se escribe, con el MISMO
// calculo que el gate del CI, incluidos los cambios sin commitear y los
// ficheros nuevos aun sin anadir (que es donde crece una rama al escribirla).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { branchSize, prSizeCommand, uncommittedSize } from "../../src/commands/pr-size.js";

const KJ = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
let dir;
const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
const lines = (n) => `${Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join("\n")}\n`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kj-prsize-"));
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.js"), lines(5));
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", "feat/x");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("branchSize", () => {
  it("counts committed, uncommitted and untracked-new lines against the base", async () => {
    writeFileSync(join(dir, "b.js"), lines(10));
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "b");
    writeFileSync(join(dir, "a.js"), lines(8)); // +3 uncommitted
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(4)); // untracked
    const s = await branchSize({ projectDir: dir, base: "main" });
    expect(s).toMatchObject({ added: 17, testAdded: 4, exempt: 0, net: 17, codeNet: 13, testNet: 4 });
  });

  // KJC-BUG-0299: what will not be part of the pipeline's commit is not the branch's size.
  it("excluded paths, tracked or untracked, do not count", async () => {
    writeFileSync(join(dir, "a.js"), lines(8)); // +3, pending before the run
    writeFileSync(join(dir, "CLAUDE.md"), lines(30)); // untracked before the run (AI-rule file: counts)
    writeFileSync(join(dir, "b.js"), lines(10)); // the run's own
    const s = await branchSize({ projectDir: dir, base: "main", exclude: ["a.js", "CLAUDE.md"] });
    expect(s).toMatchObject({ added: 10 });
  });

  it("an empty new file adds no lines, as git counts it", async () => {
    writeFileSync(join(dir, "empty.js"), "");
    expect((await branchSize({ projectDir: dir, base: "main" })).added).toBe(0);
  });

  // KJC-BUG-0434: the CI gate counts net lines; `added` stays for the readers that use it.
  it("reports the net lines too, as the CI gate counts them", async () => {
    writeFileSync(join(dir, "a.js"), lines(5).replaceAll("const", "let")); // 5 rewritten in place
    writeFileSync(join(dir, "b.js"), lines(2)); // 2 new
    const s = await branchSize({ projectDir: dir, base: "main" });
    expect(s).toMatchObject({ added: 7, net: 2 });
  });

  it("human docs are exempt, as in the CI gate", async () => {
    writeFileSync(join(dir, "README.md"), lines(50));
    const s = await branchSize({ projectDir: dir, base: "main" });
    expect(s).toMatchObject({ added: 0, exempt: 50 });
  });

  // HU-5525: as git reports the move, a test moved into the code takes its whole size there and out of the tests.
  it("a test moved into the code counts whole in the code and out of the tests", async () => {
    git("checkout", "-q", "main");
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "big.test.js"), lines(30));
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "big");
    git("checkout", "-q", "-b", "feat/move");
    git("mv", "tests/big.test.js", "big.js");
    writeFileSync(join(dir, "big.js"), lines(31));
    expect(await branchSize({ projectDir: dir, base: "main" })).toMatchObject({ net: 1, codeNet: 31, testNet: -30 });
  });
});

// KJC-TSK-1491 (KJC-BUG-0519): the CI gate runs kj pr-size with the PR's base and the budget.
describe("prSizeCommand --base --limit", () => {
  const run = async (flags, config = { projectDir: dir }) => {
    const out = [];
    const res = await prSizeCommand({ config, flags, logger: { info: (l) => out.push(l), error: (l) => out.push(l) } });
    return { res, out: out.join("\n") };
  };

  it("over the limit it fails and says by how much", async () => {
    writeFileSync(join(dir, "b.js"), lines(12));
    const { res, out } = await run({ limit: "10" });
    expect(res.over).toBe(true);
    expect(out).toContain("adds 12 net line(s) of code against main, over the limit of 10");
  });

  it("within the limit it passes, and --base wins over the configured base", async () => {
    git("checkout", "-q", "-b", "release", "main");
    writeFileSync(join(dir, "c.js"), lines(3));
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c");
    git("checkout", "-q", "-b", "feat/y");
    writeFileSync(join(dir, "d.js"), lines(4));
    const { res } = await run({ base: "release", limit: "5" }, { projectDir: dir, base_branch: "main" });
    expect(res).toMatchObject({ net: 4, base: "release", over: false });
  });

  it("refuses a limit that is not a whole number", async () => {
    await expect(run({ limit: "lots" })).rejects.toThrow("pr-size: --limit must be a whole number of lines (got lots)");
    await expect(run({ limit: "10", testLimit: "-1" })).rejects.toThrow("pr-size: --test-limit must be a whole number of lines (got -1)");
  });

  // HU-5525: code keeps its limit; tests have their own, larger one, and a failure names which.
  it("counts code and tests apart, each against its own limit, and names the one it is over", async () => {
    writeFileSync(join(dir, "b.js"), lines(3));
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(6));
    const tests = await run({ limit: "5", testLimit: "5" });
    expect(tests.res).toMatchObject({ net: 9, codeNet: 3, testNet: 6, limit: 5, testLimit: 5, overCode: false, overTests: true, over: true });
    expect(tests.out).toContain("adds 6 net line(s) of tests against main, over the test limit of 5");
    expect(tests.out).not.toContain("of code against main, over");
    const code = await run({ limit: "2", testLimit: "10" });
    expect(code.res).toMatchObject({ overCode: true, overTests: false, over: true });
    expect(code.out).toContain("adds 3 net line(s) of code against main, over the limit of 2");
    const fine = await run({ limit: "5", testLimit: "10" });
    expect(fine.res.over).toBe(false);
    expect(fine.out).toContain("3 net line(s) of code (limit 5) and 6 of tests (limit 10) against main");
  });

  it("the test limit defaults to method_gates.pr_test_size_max, else 400", async () => {
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(4));
    expect((await run({ limit: "100" })).res).toMatchObject({ testLimit: 400, over: false });
    const config = { projectDir: dir, method_gates: { pr_test_size_max: 3 } };
    expect((await run({ limit: "100" }, config)).res).toMatchObject({ testLimit: 3, overTests: true, over: true });
  });

  it("--test-limit alone still judges, with the code limit of the config (method_gates.pr_size_max, else 200)", async () => {
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(4));
    expect((await run({ testLimit: "3" })).res).toMatchObject({ limit: 200, testLimit: 3, overTests: true, over: true });
  });

  // HU-5750 (ADR 0083): a flag is the CI gate's per-PR budget; the limit not given is the commit budget, never the PR ceiling.
  it("--test-limit alone judges 500 lines of code against the commit budget (200 with no policy) and fails", async () => {
    writeFileSync(join(dir, "b.js"), lines(500));
    const { res, out } = await run({ testLimit: "400" });
    expect(res).toMatchObject({ codeNet: 500, limit: 200, testLimit: 400, overCode: true, over: true, mode: "budget", block: true });
    expect(out).toContain("adds 500 net line(s) of code against main, over the limit of 200: partition it");
  });

  // HU-5750 (ADR 0083): with no flag the PR ceiling judges; the commit budget (a policy max, commit_size_max) never does.
  it("with no flag it judges against the PR ceiling, never the commit budget", async () => {
    mkdirSync(join(dir, ".karajan"));
    writeFileSync(join(dir, ".karajan", "policy.yml"), "version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: 10 }\n");
    writeFileSync(join(dir, "b.js"), lines(30));
    const config = { projectDir: dir, method_gates: { commit_size_max: 5, commit_test_size_max: 5 } };
    const { res } = await run({}, config);
    expect(res.codeBudget).toBeGreaterThan(10);
    expect(res).toMatchObject({ limit: 2000, testLimit: 4000, source: "method_gates.pr_size_ceiling", mode: "ceiling", block: false, over: false });
  });

  // HU-5525: through the real binary, as the CI gate runs it; a hermetic KARAJAN_HOME, outside the measured repo.
  it("kj pr-size --test-limit alone exits 1 when the tests are over it", () => {
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(4));
    const home = mkdtempSync(join(tmpdir(), "kj-prsize-home-"));
    try {
      const env = { ...process.env, KARAJAN_HOME: home, KJ_NO_UPDATE_CHECK: "1" };
      const res = spawnSync(process.execPath, [KJ, "pr-size", "--test-limit", "3", "--json"], { cwd: dir, encoding: "utf8", timeout: 60_000, env });
      expect(res.status).toBe(1);
      // HU-5655: the JSON the Sentinel reads carries the budget lines the limits judge.
      expect(JSON.parse(res.stdout)).toMatchObject({ testNet: 4, testBudget: 4, codeBudget: 0, limit: 200, testLimit: 3, overTests: true, over: true });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 70_000);

  // HU-5750 (ADR 0083): the CI gate passes --limit alone and reads .testLimit and .over: its test budget stays 400.
  it("kj pr-size --limit alone keeps the commit test budget (400) and exits 1 over it, as the CI gate runs it", () => {
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "b.test.js"), lines(500));
    const home = mkdtempSync(join(tmpdir(), "kj-prsize-home-"));
    try {
      const env = { ...process.env, KARAJAN_HOME: home, KJ_NO_UPDATE_CHECK: "1" };
      const res = spawnSync(process.execPath, [KJ, "pr-size", "--limit", "200", "--json"], { cwd: dir, encoding: "utf8", timeout: 60_000, env });
      expect(res.status).toBe(1);
      expect(JSON.parse(res.stdout)).toMatchObject({ testNet: 500, limit: 200, testLimit: 400, overCode: false, overTests: true, over: true });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 70_000);
});

describe("uncommittedSize", () => {
  it("counts staged, unstaged and untracked files against HEAD while ignoring earlier branch commits", async () => {
    writeFileSync(join(dir, "committed.js"), lines(50));
    git("add", "committed.js");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "committed");
    writeFileSync(join(dir, "staged.js"), lines(6));
    git("add", "staged.js");
    writeFileSync(join(dir, "a.js"), lines(8)); // +3 unstaged
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "u.test.js"), lines(4)); // untracked
    expect(await uncommittedSize(dir)).toMatchObject({ added: 13, testAdded: 4, exempt: 0, net: 13, codeNet: 9, testNet: 4, codeBudget: 9, testBudget: 4 });
  });

  it("exempts human docs and ignores untracked .karajan files and binaries", async () => {
    writeFileSync(join(dir, "README.md"), lines(20));
    mkdirSync(join(dir, ".karajan"));
    writeFileSync(join(dir, ".karajan", "state.json"), lines(10));
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(dir, "b.js"), lines(3));
    expect(await uncommittedSize(dir)).toMatchObject({ added: 3, exempt: 20, net: 3, codeNet: 3, testNet: 0 });
  });

  it("counts new files with non-ASCII, space or newline names", async () => {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "año.js"), lines(3));
    writeFileSync(join(dir, "src", "with space.js"), lines(4));
    writeFileSync(join(dir, "src", "line\nbreak.js"), lines(5));
    expect(await uncommittedSize(dir)).toMatchObject({ added: 12, net: 12, codeNet: 12, testNet: 0 });
  });
});
