// KJC-TSK-0676 — Sonar as deterministic pre-gate of `kj review --staged`.
// With the brain outside the core (v4), skipping sonar is one decision away;
// hanging it off the review gate makes it a gate, not discipline.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const scanMock = vi.fn();
const issuesMock = vi.fn();
const lockMock = vi.fn();

vi.mock("../../src/sonar/scanner.js", async (orig) => ({
  ...(await orig()), runSonarScan: (...a) => scanMock(...a),
}));
vi.mock("../../src/sonar/api.js", () => ({ getOpenIssues: (...a) => issuesMock(...a) }));

// What a verbose scanner prints for the files it indexed (paths relative to the base dir).
const scanLog = (...files) => files.map((f) => `[DEBUG] ScannerEngine: '${f}' indexed with language 'js'`).join("\n");
vi.mock("../../src/utils/tool-governor.js", () => ({ acquireToolLock: (...a) => lockMock(...a) }));

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runSonarPregate, addedLinesByFile, groupByScanRoot, issueFile } from "../../src/review/sonar-pregate.js";

// KJC-TSK-0838 step 3 — monorepo: a package with its own sonar-project.properties
// is scanned from there; a root-scoped scan never indexes it (what let 4 PRs
// under packages/radar through).
const radarOwnsProperties = (p) => p.endsWith(join("packages", "radar", "sonar-project.properties"));

describe("groupByScanRoot", () => {
  it("maps each staged file to the nearest directory owning a sonar-project.properties, root by default", () => {
    const g = groupByScanRoot(["src/a.js", "packages/radar/backend/x.py", "packages/radar/frontend/y.ts", "docs/z.md"], { root: "/repo", exists: radarOwnsProperties });
    expect([...g.entries()]).toEqual([
      ["", ["src/a.js", "docs/z.md"]],
      ["packages/radar", ["packages/radar/backend/x.py", "packages/radar/frontend/y.ts"]],
    ]);
  });
});

describe("addedLinesByFile", () => {
  it("maps +++ b/ files to the NEW line numbers their hunks add; deletions map nothing", () => {
    const diff = [
      "diff --git a/src/a.js b/src/a.js",
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "@@ -10,2 +12,3 @@ context",
      "@@ -40 +50 @@",
      "diff --git a/src/gone.js b/src/gone.js",
      "--- a/src/gone.js",
      "+++ /dev/null",
      "@@ -1,5 +0,0 @@",
    ].join("\n");
    const m = addedLinesByFile(diff);
    expect([...m.get("src/a.js")]).toEqual([12, 13, 14, 50]);
    expect(m.size).toBe(1); // a deleted file adds no lines
  });
});

const release = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  lockMock.mockResolvedValue({ release });
  scanMock.mockResolvedValue({ ok: true, projectKey: "kj-test", stdout: scanLog("src/a.js", "src/b.js") });
});

// KJC-TSK-0838 — coverage is PROVED by the scanner's own index, never
// inferred from config: a staged source the scan never indexed is uncovered.
// This is how 4 PRs under packages/radar passed a root-scoped scan as clean.
describe("runSonarPregate coverage", () => {
  it("runs the scan verbose and lists which staged sources it indexed and which it never saw", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    // exists: () => false — a single root scan; the monorepo case has its own test.
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js", "packages/radar/app/x.py", "README.md"], exists: () => false });
    expect(scanMock).toHaveBeenCalledWith({}, null, { verbose: true });
    expect(r.projectKey).toBe("kj-test");
    expect(r.covered).toEqual(["src/a.js"]);
    expect(r.uncovered).toEqual(["packages/radar/app/x.py"]); // README is not a source: neither
  });

  // KJC-TSK-1078: a third-party PR's clone need not be the cwd; the scan runs there.
  it("scans the project directory it is given, not the cwd", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"], exists: () => false, projectDir: "/clones/pr-42" });
    expect(scanMock).toHaveBeenLastCalledWith({}, null, { verbose: true, cwd: "/clones/pr-42" });
  });

  it("scans each package from its own properties; paths and issues come back repo-relative", async () => {
    scanMock.mockImplementation(async (_c, _k, opts) => (opts.cwd
      ? { ok: true, projectKey: "radar", stdout: scanLog("backend/x.py") }
      : { ok: true, projectKey: "kj-test", stdout: scanLog("src/a.js") }));
    issuesMock.mockImplementation(async (_c, key) => (key === "radar"
      ? { total: 1, issues: [issue("backend/x.py", "CRITICAL", { component: "radar:backend/x.py" })] }
      : { total: 0, issues: [] }));
    const staged = ["src/a.js", "packages/radar/backend/x.py", "packages/radar/backend/y.py"];
    const r = await runSonarPregate({ config: {}, stagedFiles: staged, exists: radarOwnsProperties });
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(scanMock.mock.calls[1][2]).toEqual({ verbose: true, cwd: join(process.cwd(), "packages/radar") });
    expect(r.projectKey).toBe("kj-test,radar");
    expect(r.covered).toEqual(["src/a.js", "packages/radar/backend/x.py"]);
    expect(r.uncovered).toEqual(["packages/radar/backend/y.py"]);
    expect(r.blocking.map(issueFile)).toEqual(["packages/radar/backend/x.py"]);
  });

  it("a scan log that names no indexed file is an unavailable gate, not silent full coverage", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    scanMock.mockResolvedValue({ ok: true, projectKey: "kj-test", stdout: "[INFO] ANALYSIS SUCCESSFUL" });
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"] });
    expect(r.available).toBe(false);
    expect(r.reason).toMatch(/coverage cannot be proved/);
  });
});

const issue = (file, severity, extra = {}) => ({
  component: `kj-test:${file}`, severity, rule: "js:S000", line: 7, message: "m", ...extra,
});

describe("runSonarPregate", () => {
  it("filters to staged files and splits blocking from advisory", async () => {
    issuesMock.mockResolvedValue({ total: 4, issues: [
      issue("src/a.js", "CRITICAL"),
      issue("src/a.js", "MINOR"),
      issue("src/untouched.js", "BLOCKER"),
      issue("src/b.js", "MAJOR"),
    ] });
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js", "src/b.js"] });
    expect(r.available).toBe(true);
    expect(r.blocking.map((i) => i.severity)).toEqual(["CRITICAL"]);
    expect(r.advisory.map((i) => i.severity)).toEqual(["MINOR", "MAJOR"]);
    expect(r.totalProject).toBe(4);
    expect(release).toHaveBeenCalled(); // lock always released
  });

  // KJC-BUG-0368 (#2216): reviews on one machine share scanner slots, not one global lock.
  it("takes a scanner slot (2 by default, sonarqube.max_parallel_scans) and refuses a bad value loudly", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"] });
    expect(lockMock).toHaveBeenLastCalledWith("sonar-scanner", expect.objectContaining({ slots: 2 }));
    await runSonarPregate({ config: { sonarqube: { max_parallel_scans: 4 } }, stagedFiles: ["src/a.js"] });
    expect(lockMock).toHaveBeenLastCalledWith("sonar-scanner", expect.objectContaining({ slots: 4 }));
    const bad = await runSonarPregate({ config: { sonarqube: { max_parallel_scans: 0 } }, stagedFiles: ["src/a.js"] });
    expect(bad).toMatchObject({ available: false, reason: expect.stringMatching(/max_parallel_scans/) });
    const { safeParseConfig } = await import("../../src/config/schema.js");
    expect(safeParseConfig({ sonarqube: { max_parallel_scans: 3 } }).success).toBe(true);
    expect(safeParseConfig({ sonarqube: { max_parallel_scans: 0 } }).success).toBe(false);
  });

  // KJC-TSK-0795 AC3 (epic KJC-PCS-0082) — measured in GREBLA: a 3-line PR
  // listed 30+ preexisting issues and got blocked by debt it never touched.
  // Only issues on lines the diff ADDS may veto; the rest is trend, not veto.
  it("with touched lines, a BLOCKER on an untouched line is preexisting — reported, never blocking", async () => {
    issuesMock.mockResolvedValue({ total: 3, issues: [
      issue("src/a.js", "BLOCKER", { line: 7 }),
      issue("src/a.js", "BLOCKER", { line: 200 }),
      issue("src/a.js", "MINOR", { line: 8 }),
    ] });
    const touched = new Map([["src/a.js", new Set([7, 8])]]);
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"], touchedLines: touched });
    expect(r.blocking.map((i) => i.line)).toEqual([7]);
    expect(r.advisory.map((i) => i.line)).toEqual([8]);
    expect(r.preexisting.map((i) => i.line)).toEqual([200]);
  });

  it("an issue with no line never blocks — file-level debt is trend", async () => {
    issuesMock.mockResolvedValue({ total: 1, issues: [issue("src/a.js", "BLOCKER", { line: undefined })] });
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"], touchedLines: new Map([["src/a.js", new Set([1])]]) });
    expect(r.blocking).toEqual([]);
    expect(r.preexisting).toHaveLength(1);
  });

  it("without touchedLines the old behavior stands — callers that cannot compute the diff", async () => {
    issuesMock.mockResolvedValue({ total: 1, issues: [issue("src/a.js", "BLOCKER", { line: 200 })] });
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"] });
    expect(r.blocking).toHaveLength(1);
  });

  it("reads the issues on the host the scan used, not the configured one", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    scanMock.mockResolvedValue({ ok: true, projectKey: "kj-test", host: "http://localhost:9001", stdout: scanLog("src/a.js") });
    await runSonarPregate({ config: { sonarqube: { host: "http://localhost:9000" } }, stagedFiles: ["src/a.js"] });
    expect(issuesMock.mock.calls[0][0].sonarqube.host).toBe("http://localhost:9001");
  });

  it("degrades gracefully when the scan fails or the server is down", async () => {
    scanMock.mockResolvedValue({ ok: false, stderr: "connect ECONNREFUSED" });
    const r = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"] });
    expect(r).toMatchObject({ available: false, reason: expect.stringContaining("ECONNREFUSED") });

    issuesMock.mockRejectedValue(new Error("401 auth"));
    scanMock.mockResolvedValue({ ok: true, projectKey: "kj-test" });
    const r2 = await runSonarPregate({ config: {}, stagedFiles: ["src/a.js"] });
    expect(r2.available).toBe(false);
    expect(release).toHaveBeenCalled();
  });

  it("is disabled by config without touching sonar", async () => {
    const r = await runSonarPregate({ config: { review_gate: { sonar: false } }, stagedFiles: ["src/a.js"] });
    expect(r.available).toBe(false);
    expect(scanMock).not.toHaveBeenCalled();
  });

  it("never runs two scans at once — waits on the governor lock", async () => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    await runSonarPregate({ config: {}, stagedFiles: [] });
    expect(lockMock).toHaveBeenCalledWith("sonar-scanner", expect.anything());
    expect(lockMock.mock.invocationCallOrder[0]).toBeLessThan(scanMock.mock.invocationCallOrder[0]);
  });
});

// HU-5163: a staged source outside sonar.sources is analysed too, never refused unanalysed.
describe("runSonarPregate sources outside sonar.sources", () => {
  const dirs = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const PROPS = "sonar.projectKey=kj-test\nsonar.sources=src\nsonar.tests=checks\nsonar.test.inclusions=**/*.itcase.js\nsonar.exclusions=**/gen/**\n";
  const project = (files, pkg = "") => {
    const dir = mkdtempSync(join(tmpdir(), "kj-pregate-"));
    dirs.push(dir);
    for (const f of ["sonar-project.properties", ...files]) {
      const full = join(dir, pkg, f);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, f === "sonar-project.properties" ? PROPS : "x\n");
    }
    return dir;
  };
  // The scanner indexes src/a.js, plus whatever kj adds.
  beforeEach(() => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    scanMock.mockImplementation(async (_c, _k, o) =>
      ({ ok: true, projectKey: "kj-test", stdout: scanLog("src/a.js", ...(o.extraSources ?? [])) }));
  });
  const run = (projectDir, stagedFiles, logger = null) => runSonarPregate({ config: {}, stagedFiles, projectDir, logger });

  it("scans once more with them: covered, their issues block, and the log says it once", async () => {
    const dir = project(["src/a.js", "vitest.config.js"]);
    issuesMock.mockResolvedValue({ total: 1, issues: [issue("vitest.config.js", "BLOCKER")] });
    const logger = { warn: vi.fn() };
    const r = await run(dir, ["src/a.js", "vitest.config.js"], logger);
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(scanMock.mock.calls[1][2]).toEqual({ verbose: true, cwd: dir, extraSources: ["vitest.config.js"] });
    expect(r.uncovered).toEqual([]);
    expect(r.blocking.map(issueFile)).toEqual(["vitest.config.js"]);
    expect(issuesMock).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls).toEqual([["sonar: 1 source(s) outside sonar.sources analysed too: vitest.config.js"]]);
  });

  it("in a nested package the added paths are relative to it", async () => {
    const dir = project(["src/a.js", "vitest.config.js"], "packages/x");
    const r = await run(dir, ["packages/x/vitest.config.js"]);
    expect(scanMock.mock.calls[1][2].extraSources).toEqual(["vitest.config.js"]);
    expect(r.covered).toEqual(["packages/x/vitest.config.js"]);
  });

  it("excluded, test, already declared, missing or oddly named files are not added and stay uncovered", async () => {
    const odd = ["gen/a.js", "checks/helper.js", "other/b.itcase.js", "src/unindexed.js", "a b.js", "a,b.js", 'a"b.js', "a'b.js", "a\\b.js", "a\u0001b.js", "-Dsonar.js"];
    const dir = project(["src/a.js", ...odd]);
    const staged = [...odd, "gone.js"];
    const layout = { tests: [], testInclusions: [], testExclusions: [], exclusions: [] };
    const r = await runSonarPregate({ config: {}, stagedFiles: staged, projectDir: dir, layout });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(r.uncovered).toEqual(staged);
  });

  it("a first scan that indexes no file runs again with the addable sources", async () => {
    const dir = project(["vitest.config.js"]);
    scanMock.mockImplementation(async (_c, _k, o) =>
      ({ ok: true, projectKey: "kj-test", stdout: scanLog(...(o.extraSources ?? [])) }));
    const r = await run(dir, ["vitest.config.js"]);
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(r.covered).toEqual(["vitest.config.js"]);
  });

  it("a first scan that fails is not retried", async () => {
    const dir = project(["vitest.config.js"]);
    scanMock.mockResolvedValue({ ok: false, stderr: "boom", stdout: "" });
    expect(await run(dir, ["vitest.config.js"])).toEqual({ available: false, reason: "boom" });
    expect(scanMock).toHaveBeenCalledTimes(1);
  });

  it("a second scan that fails is the result, never the first one's", async () => {
    const dir = project(["src/a.js", "vitest.config.js"]);
    scanMock
      .mockResolvedValueOnce({ ok: true, projectKey: "kj-test", stdout: scanLog("src/a.js") })
      .mockResolvedValueOnce({ ok: false, stderr: "indexed twice" });
    const logger = { warn: vi.fn() };
    expect(await run(dir, ["vitest.config.js"], logger)).toEqual({ available: false, reason: "indexed twice" });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(issuesMock).not.toHaveBeenCalled();
  });
});

// HU-5158: no properties and no src/, lib/ or app/: ONE scan, over the diff's code.
describe("runSonarPregate on a project with no src, lib or app", () => {
  const dirs = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const project = (files) => {
    const dir = mkdtempSync(join(tmpdir(), "kj-pregate-bare-"));
    dirs.push(dir);
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "x\n");
    }
    return dir;
  };
  const indexes = (...own) => async (_c, _k, o) =>
    ({ ok: true, projectKey: "kj-test", stdout: scanLog(...own, ...(o.extraSources ?? [])), note: "the note" });
  beforeEach(() => {
    issuesMock.mockResolvedValue({ total: 0, issues: [] });
    scanMock.mockImplementation(indexes());
  });

  it.each([
    ["a Laravel-like layout", ["routes/web.php", "config/x.php"]],
    ["a Python package at the root", ["mypkg/mod.py", "setup.py"]],
    ["a flat JS repo", ["index.js"]],
  ])("scans %s once, where the code is, and writes nothing", async (_name, files) => {
    const dir = project(files);
    const logger = { warn: vi.fn() };
    const r = await runSonarPregate({ config: {}, stagedFiles: files, projectDir: dir, logger });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(scanMock.mock.calls[0][2]).toEqual({ verbose: true, cwd: dir, extraSources: files });
    expect(r.covered).toEqual(files);
    expect(r.uncovered).toEqual([]);
    expect(logger.warn.mock.calls).toEqual([["the note"]]);
    expect(existsSync(join(dir, "sonar-project.properties"))).toBe(false);
  });

  it("a docs-only diff passes no extra source and keeps the skipped result", async () => {
    const dir = project(["README.md"]);
    scanMock.mockResolvedValue({ ok: false, skipped: true, stdout: "", stderr: "sonar: nothing" });
    expect(await runSonarPregate({ config: {}, stagedFiles: ["README.md"], projectDir: dir })).toEqual({ available: false, reason: "sonar: nothing" });
    expect(scanMock.mock.calls.map((c) => c[2])).toEqual([{ verbose: true, cwd: dir }]);
  });

  it("with src present and the diff's code elsewhere, that code is added by a second scan", async () => {
    const dir = project(["src/a.js", "index.js"]);
    scanMock.mockImplementation(indexes("src/a.js"));
    const r = await runSonarPregate({ config: {}, stagedFiles: ["index.js"], projectDir: dir });
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(scanMock.mock.calls[1][2].extraSources).toEqual(["index.js"]);
    expect(r.covered).toEqual(["index.js"]);
  });
});
