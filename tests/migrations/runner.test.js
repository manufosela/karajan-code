// HU-5569 (ADR 0077): per-project migrations ledger in the Karajan home, home lock, and retiring !.karajan/kj.config.yml.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runProjectMigrations } from "../../src/migrations/runner.js";

const RUNNER_URL = new URL("../../src/migrations/runner.js", import.meta.url).href;
const CHILD = 'import { appendFileSync } from "node:fs"; const [u, p, id, tag, f, ms] = process.argv.slice(1); const { runProjectMigrations } = await import(u); const run = async () => { appendFileSync(f, `start:${tag}\\n`); await new Promise((r) => setTimeout(r, Number(ms))); appendFileSync(f, `end:${tag}\\n`); return [tag]; }; process.stdout.write(JSON.stringify(await runProjectMigrations(p, { migrations: [{ id, run }] })));';

let tmp, home;
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe" });
const makeDir = (name) => { const dir = join(tmp, name); mkdirSync(dir, { recursive: true }); return dir; };
const makeRepo = (name, gitignore) => {
  const dir = makeDir(name);
  git(dir, "init", "-q"); git(dir, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "init");
  if (gitignore !== undefined) writeFileSync(join(dir, ".gitignore"), gitignore, "utf8");
  return dir;
};
const readLedger = () => (existsSync(join(home, "migrations.json")) ? JSON.parse(readFileSync(join(home, "migrations.json"), "utf8")) : null);
const entryOf = (ledger, key) => ledger?.projects?.[key] ?? ledger?.[key];
const spawnPass = (projectDir, { id, tag, traceFile, delayMs = 300 }) => new Promise((resolve) => {
  const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD, "--", RUNNER_URL, projectDir, id, tag, traceFile, String(delayMs)], { env: { ...process.env, KARAJAN_HOME: home, KJ_HOME: "" }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (d) => { stdout += d; }); child.stderr.on("data", (d) => { stderr += d; });
  child.on("close", (code) => { let result = null; try { result = JSON.parse(stdout); } catch { /* non-JSON */ } resolve({ code, stdout, stderr, result }); });
});

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kj-migrations-")); home = makeDir("home");
  vi.stubEnv("KARAJAN_HOME", home); vi.stubEnv("KJ_HOME", "");
  return () => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); };
});

describe("runProjectMigrations (HU-5569)", () => {
  it("runs unrecorded migrations once keyed by realpath(git-common-dir), shared across worktrees, and repeats nothing next run", async () => {
    const repo = makeRepo("repo"), lane = join(tmp, "lane"), link = join(tmp, "repo-link");
    git(repo, "worktree", "add", "-q", lane); symlinkSync(repo, link);
    const key = realpathSync(join(repo, ".git")), calls = [];
    const m1 = { id: "m1", run: async () => { calls.push("m1"); return ["MARKER_ONE"]; } };
    const m2 = { id: "m2", run: async () => { calls.push("m2"); return ["MARKER_TWO"]; } };
    expect(await runProjectMigrations(link, { migrations: [m1] })).toEqual({ reports: ["MARKER_ONE"], failures: [] });
    expect(await runProjectMigrations(lane, { migrations: [m1] })).toEqual({ reports: [], failures: [] });
    expect(await runProjectMigrations(repo, { migrations: [m1, m2] })).toEqual({ reports: ["MARKER_TWO"], failures: [] });
    expect([calls, JSON.stringify(entryOf(readLedger(), key))]).toEqual([["m1", "m2"], expect.stringMatching(/m1[\s\S]*m2|m2[\s\S]*m1/)]);
  });

  it("keys a non-git project by the realpath of its folder and skips recorded migrations on a second run", async () => {
    const plain = makeDir("plain"), link = join(tmp, "plain-link"), key = realpathSync(plain);
    symlinkSync(plain, link);
    let runs = 0;
    const migrations = [{ id: "m-plain", run: async () => { runs += 1; return ["MARKER_PLAIN"]; } }];
    expect(await runProjectMigrations(link, { migrations })).toEqual({ reports: ["MARKER_PLAIN"], failures: [] });
    expect(await runProjectMigrations(plain, { migrations })).toEqual({ reports: [], failures: [] });
    expect([runs, JSON.stringify(entryOf(readLedger(), key))]).toEqual([1, expect.stringContaining("m-plain")]);
  });

  it.each([
    ["LF with root exclude", "# MARKER_TOP\n.karajan/*\n!.karajan/review-gate\n!.karajan/kj.config.yml\n*.log\n", "# MARKER_TOP\n.karajan/*\n!.karajan/review-gate\n*.log\n"],
    ["CRLF with root exclude", "# MARKER_TOP\r\n.karajan/\r\n!.karajan/kj.config.yml\r\n*.log\r\n", "# MARKER_TOP\r\n.karajan/\r\n*.log\r\n"],
    ["LF without root exclude", "dist/\n  !.karajan/kj.config.yml\n*.log\n", "dist/\n.karajan/kj.config.yml\n*.log\n"],
    ["CRLF without root exclude", "dist/\r\n!.karajan/kj.config.yml\r\n*.log\r\n", "dist/\r\n.karajan/kj.config.yml\r\n*.log\r\n"],
  ])("retires !.karajan/kj.config.yml as HU-5556 retireLines does (%s), keeps every other byte, names the file changed, and is a no-op next run", async (_label, before, expected) => {
    const repo = makeRepo("gi", before), first = await runProjectMigrations(repo);
    expect([readFileSync(join(repo, ".gitignore"), "utf8"), first.failures, Boolean(entryOf(readLedger(), realpathSync(join(repo, ".git"))))]).toEqual([expected, [], true]);
    expect(first.reports).toEqual([expect.stringContaining(".gitignore")]);
    expect([await runProjectMigrations(repo), readFileSync(join(repo, ".gitignore"), "utf8")]).toEqual([{ reports: [], failures: [] }, expected]);
  });

  it("changes nothing and reports nothing when .gitignore has no re-include or does not exist", async () => {
    const keep = "# MARKER_KEEP\n.karajan/*\n!.karajan/review-gate\n";
    const clean = makeRepo("clean", keep), empty = makeRepo("empty");
    expect([await runProjectMigrations(clean), readFileSync(join(clean, ".gitignore"), "utf8")]).toEqual([{ reports: [], failures: [] }, keep]);
    expect([await runProjectMigrations(empty), existsSync(join(empty, ".gitignore"))]).toEqual([{ reports: [], failures: [] }, false]);
  });

  it("returns a fixed failure message without leaking error content for a missing dir or throwing migration, and retries the failed one next run", async () => {
    const missing = join(tmp, "gone-project"), gone = await runProjectMigrations(missing);
    expect([gone.reports, gone.failures.length, Boolean(entryOf(readLedger(), missing))]).toEqual([[], 1, false]);
    expect(gone.failures[0]).toMatch(/\S/);
    const repo = makeRepo("fail-repo"), key = realpathSync(join(repo, ".git"));
    let okCount = 0, badCount = 0;
    const migrations = [
      { id: "m-ok", run: async () => { okCount += 1; return ["MARKER_OK"]; } },
      { id: "m-bad", run: async () => { badCount += 1; if (badCount === 1) throw new Error("MARKER_LEAKED_FILE_BODY"); return ["MARKER_RETRY_OK"]; } },
    ];
    const first = await runProjectMigrations(repo, { migrations });
    expect([first.reports, first.failures.length, Boolean(first.failures[0]?.includes("MARKER_LEAKED_FILE_BODY"))]).toEqual([["MARKER_OK"], 1, false]);
    expect([first.failures[0], JSON.stringify(entryOf(readLedger(), key))]).toEqual([expect.stringMatching(/\S/), expect.stringContaining("m-ok")]);
    expect(JSON.stringify(entryOf(readLedger(), key))).not.toContain("m-bad");
    expect(await runProjectMigrations(repo, { migrations })).toEqual({ reports: ["MARKER_RETRY_OK"], failures: [] });
    expect([okCount, badCount, JSON.stringify(entryOf(readLedger(), key))]).toEqual([1, 2, expect.stringContaining("m-bad")]);
  });

  it("serializes two concurrent processes on the same home: same project repeats nothing, and two projects never overlap or lose ledger writes", async () => {
    const same = makeRepo("race-same"), traceSame = join(tmp, "trace-same.log");
    const [p1, p2] = await Promise.all([spawnPass(same, { id: "m-race", tag: "p1", traceFile: traceSame }), spawnPass(same, { id: "m-race", tag: "p2", traceFile: traceSame })]);
    expect([p1.code, p2.code, p1.result?.failures, p2.result?.failures]).toEqual([0, 0, [], []]);
    const sameLines = readFileSync(traceSame, "utf8").trim().split("\n");
    expect([sameLines.length, sameLines[0].replace("start:", ""), [p1.result.reports.length, p2.result.reports.length].toSorted((x, y) => x - y)]).toEqual([2, sameLines[1]?.replace("end:", ""), [0, 1]]);
    const repoA = makeRepo("race-a"), repoB = makeRepo("race-b"), traceHome = join(tmp, "trace-home.log");
    const [a, b] = await Promise.all([spawnPass(repoA, { id: "m-home", tag: "A", traceFile: traceHome }), spawnPass(repoB, { id: "m-home", tag: "B", traceFile: traceHome })]);
    expect([a.code, b.code, a.result?.failures, b.result?.failures]).toEqual([0, 0, [], []]);
    expect([["start:A", "end:A", "start:B", "end:B"], ["start:B", "end:B", "start:A", "end:A"]]).toContainEqual(readFileSync(traceHome, "utf8").trim().split("\n"));
    const ledger = readLedger();
    expect([JSON.stringify(entryOf(ledger, realpathSync(join(repoA, ".git")))), JSON.stringify(entryOf(ledger, realpathSync(join(repoB, ".git"))))]).toEqual([expect.stringContaining("m-home"), expect.stringContaining("m-home")]);
  });
});
