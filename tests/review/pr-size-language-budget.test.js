// HU-5655: per-language PR size budgets, automatic by file extension.
// Net lines per file count divided by its language factor (2 Swift/ObjC; 1.5 Kotlin/Java/C#/Dart/Scala/C/C++;
// 1.25 Go/Rust/PHP/CSS/SCSS/HTML/Vue/Svelte/Astro; 1 JS/TS/Python/Ruby/other) on both code (200) and test (400) budgets.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reviewMock = vi.fn();
vi.mock("../../src/review/one-shot-review.js", () => ({ runOneShotReview: (...a) => reviewMock(...a) }));
vi.mock("../../src/review/sonar-pregate.js", async (orig) => ({
  ...(await orig()),
  runSonarPregate: vi.fn(async ({ stagedFiles }) => ({ available: true, projectKey: "t", blocking: [], advisory: [], covered: stagedFiles, uncovered: [] })),
}));
vi.mock("../../src/review/card-first.js", async (orig) => ({
  ...(await orig()),
  checkCardFirst: vi.fn().mockResolvedValue({ ok: true, mode: "pass" }),
}));

import { policyCommand } from "../../src/commands/policy.js";
import { prSizeCommand } from "../../src/commands/pr-size.js";
import { reviewGateCommand } from "../../src/commands/review-gate.js";
import { prRequirementChecks, sizeCheck } from "../../src/review/pr-requirements.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";
import { seedRagLedger } from "./_seed-rag-ledger.js";

const codeLines = (n) => `${Array.from({ length: n }, (_, i) => `line_${i}`).join("\n")}\n`;
const makeLogger = () => {
  const lines = [];
  return { lines, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
};

describe("language factors by file extension (sizeCheck / prRequirementChecks)", () => {
  it.each([
    // Factor 2: Swift and Objective-C
    ["src/App.swift", 400, 402, 201], ["src/App.m", 400, 402, 201], ["src/App.mm", 400, 402, 201],
    // Factor 1.5: Kotlin, Java, C#, Dart, Scala, C and C++
    ["src/App.kt", 300, 303, 202], ["src/App.kts", 300, 303, 202], ["src/App.java", 300, 303, 202],
    ["src/App.cs", 300, 303, 202], ["src/app.dart", 300, 303, 202], ["src/App.scala", 300, 303, 202],
    ["src/app.c", 300, 303, 202], ["src/app.cpp", 300, 303, 202],
    // Factor 1.25: Go, Rust, PHP, CSS/SCSS, HTML, Vue, Svelte and Astro
    ["src/app.go", 250, 255, 204], ["src/lib.rs", 250, 255, 204], ["src/App.php", 250, 255, 204],
    ["src/style.css", 250, 255, 204], ["src/style.scss", 250, 255, 204], ["src/index.html", 250, 255, 204],
    ["src/App.vue", 250, 255, 204], ["src/App.svelte", 250, 255, 204], ["src/Page.astro", 250, 255, 204],
    // Factor 1: JS/TS, Python, Ruby and any other file
    ["src/app.js", 200, 201, 201], ["src/app.ts", 200, 201, 201], ["src/app.tsx", 200, 201, 201],
    ["src/app.py", 200, 201, 201], ["src/app.rb", 200, 201, 201], ["config/data.json", 200, 201, 201],
    ["CLAUDE.md", 200, 201, 201],
  ])("%s allows %i raw lines at limit 200 and rejects %i (budget %i)", (file, maxRaw, overRaw, overBudget) => {
    const atLimit = sizeCheck({ numstat: `${maxRaw}\t0\t${file}\n`, limit: 200 });
    const over = sizeCheck({ numstat: `${overRaw}\t0\t${file}\n`, limit: 200 });
    expect(atLimit.ok).toBe(true);
    expect(over.ok).toBe(false);
    expect(over.detail).toMatch(new RegExp(`\\b${overRaw}\\b`));
    expect(over.detail).toMatch(new RegExp(`\\b${overBudget}\\b`));
  });

  it("rejects fractional overshoot (401 Swift lines), weights net lines after deletions and handles uppercase extensions", () => {
    expect(sizeCheck({ numstat: "401\t0\tsrc/App.swift\n", limit: 200 }).ok).toBe(false);
    const netted = sizeCheck({ numstat: "500\t100\tsrc/App.swift\n", limit: 200 });
    expect(netted.ok).toBe(true);
    expect(netted.detail).toMatch(/\b400\b/);
    expect(netted.detail).toMatch(/\b200\b/);
    expect(sizeCheck({ numstat: "400\t0\tsrc/App.SWIFT\n", limit: 200 }).ok).toBe(true);
  });

  it("spends each language's share of the same budget in a mixed PR and names raw and budget lines", () => {
    const fitTwo = sizeCheck({ numstat: "100\t0\tsrc/a.js\n200\t0\tsrc/B.swift\n", limit: 200 });
    expect(fitTwo.ok).toBe(true);
    expect(fitTwo.detail).toMatch(/\b300\b/);
    expect(fitTwo.detail).toMatch(/\b200\b/);

    const overTwo = sizeCheck({ numstat: "100\t0\tsrc/a.js\n202\t0\tsrc/B.swift\n", limit: 200 });
    expect(overTwo.ok).toBe(false);
    expect(overTwo.detail).toMatch(/\b302\b/);
    expect(overTwo.detail).toMatch(/\b201\b/);

    expect(sizeCheck({ numstat: "100\t0\tsrc/a.js\n100\t0\tsrc/B.swift\n75\t0\tsrc/C.kt\n", limit: 200 }).ok).toBe(true);
    const overFour = sizeCheck({ numstat: "100\t0\tsrc/a.js\n100\t0\tsrc/B.swift\n75\t0\tsrc/C.kt\n5\t0\tsrc/d.go\n", limit: 200 });
    expect(overFour.ok).toBe(false);
    expect(overFour.detail).toMatch(/\b280\b/);
    expect(overFour.detail).toMatch(/\b204\b/);
  });

  it("applies the same language factors to the 400-line test budget (800 for Swift tests)", () => {
    const swiftOk = sizeCheck({ numstat: "800\t0\ttests/AppTests.swift\n", limit: 200, testLimit: 400 });
    expect(swiftOk.ok).toBe(true);
    expect(swiftOk.detail).toMatch(/\b800\b/);
    expect(swiftOk.detail).toMatch(/\b400\b/);

    const swiftOver = sizeCheck({ numstat: "802\t0\ttests/AppTests.swift\n", limit: 200, testLimit: 400 });
    expect(swiftOver.ok).toBe(false);
    expect(swiftOver.detail).toMatch(/\b802\b/);
    expect(swiftOver.detail).toMatch(/\b401\b/);

    expect(sizeCheck({ numstat: "200\t0\ttests/a.test.js\n300\t0\ttests/BTest.kt\n", limit: 200, testLimit: 400 }).ok).toBe(true);
    const mixedOver = sizeCheck({ numstat: "200\t0\ttests/a.test.js\n303\t0\ttests/BTest.kt\n", limit: 200, testLimit: 400 });
    expect(mixedOver.ok).toBe(false);
    expect(mixedOver.detail).toMatch(/\b503\b/);
    expect(mixedOver.detail).toMatch(/\b402\b/);
  });

  it("prRequirementChecks judges the weighted budget and names both raw and budget lines", async () => {
    const run = (stat) => async (_dir, args) => (args[0] === "diff" ? stat : "abc123\x1ffeat: swift\x1f\x1e");
    const okSize = (await prRequirementChecks({ range: "main...pr", projectDir: "/nowhere", config: { method_gates: { pr_size_ceiling: 200 } }, run: run("350\t0\tsrc/App.swift\0") })).find((c) => c.id === "size");
    expect(okSize.ok).toBe(true);
    expect(okSize.detail).toMatch(/\b350\b/);
    expect(okSize.detail).toMatch(/\b175\b/);

    const badSize = (await prRequirementChecks({ range: "main...pr", projectDir: "/nowhere", config: { method_gates: { pr_size_ceiling: 200 } }, run: run("420\t0\tsrc/App.swift\0") })).find((c) => c.id === "size");
    expect(badSize.ok).toBe(false);
    expect(badSize.detail).toMatch(/\b420\b/);
    expect(badSize.detail).toMatch(/\b210\b/);
  });

  it("keeps today's exact numbers and phrasing for a JS/TS-only diff with no config", () => {
    const ok = sizeCheck({ numstat: "200\t0\tsrc/a.ts\n400\t0\ttests/a.test.ts\n", limit: 200, testLimit: 400 });
    expect(ok.ok).toBe(true);
    expect(ok.detail).toContain("200 net lines of code and 400 of tests");

    const bad = sizeCheck({ numstat: "201\t0\tsrc/a.ts\n", limit: 200, testLimit: 400 });
    expect(bad.ok).toBe(false);
    expect(bad.detail).toContain("201 net lines of code, over the 200-line limit");
  });
});

describe("kj pr-size weighted language budgets", () => {
  let dir;
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", env: isolatedGitEnv() });
  const runPrSize = async (flags, config = { projectDir: dir }) => {
    const log = makeLogger();
    const res = await prSizeCommand({ config, flags, logger: log });
    return { res, out: log.lines.join("\n") };
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-prsize-lang-"));
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
    git("checkout", "-q", "-b", "feat/lang");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("allows 400 Swift code lines at --limit 200, rejects 402, and names raw and budget lines", async () => {
    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(400));
    const atLimit = await runPrSize({ limit: "200" });
    expect(atLimit.res.over).toBe(false);
    expect(atLimit.out).toMatch(/\b400\b/);
    expect(atLimit.out).toMatch(/\b200\b/);

    const info = await runPrSize({});
    expect(info.out).toMatch(/\b400\b/);
    expect(info.out).toMatch(/\b200\b/);

    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(402));
    const over = await runPrSize({ limit: "200" });
    expect(over.res).toMatchObject({ overCode: true, overTests: false, over: true });
    expect(over.out).toMatch(/\b402\b/);
    expect(over.out).toMatch(/\b201\b/);
  });

  it("treats custom --limit as the base and splits mixed-language PRs across the same budget", async () => {
    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(200));
    expect((await runPrSize({ limit: "100" })).res.over).toBe(false);
    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(202));
    const overCustom = await runPrSize({ limit: "100" });
    expect(overCustom.res.overCode).toBe(true);
    expect(overCustom.out).toMatch(/\b202\b/);
    expect(overCustom.out).toMatch(/\b101\b/);

    fs.writeFileSync(path.join(dir, "src", "a.js"), codeLines(100));
    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(200));
    const mixedOk = await runPrSize({ limit: "200" });
    expect(mixedOk.res.over).toBe(false);
    expect(mixedOk.out).toMatch(/\b300\b/);
    expect(mixedOk.out).toMatch(/\b200\b/);

    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(202));
    const mixedOver = await runPrSize({ limit: "200" });
    expect(mixedOver.res.overCode).toBe(true);
    expect(mixedOver.out).toMatch(/\b302\b/);
    expect(mixedOver.out).toMatch(/\b201\b/);
  });

  it("allows 800 Swift test lines under the default 400 test budget and rejects 802", async () => {
    fs.writeFileSync(path.join(dir, "tests", "AppTests.swift"), codeLines(800));
    expect((await runPrSize({ limit: "200" })).res).toMatchObject({ overTests: false, over: false });

    fs.writeFileSync(path.join(dir, "tests", "AppTests.swift"), codeLines(802));
    const over = await runPrSize({ limit: "200" });
    expect(over.res).toMatchObject({ overCode: false, overTests: true, over: true });
    expect(over.out).toMatch(/\b802\b/);
    expect(over.out).toMatch(/\b401\b/);
  });

  it("keeps today's exact numbers for a JS-only branch with no config", async () => {
    fs.writeFileSync(path.join(dir, "src", "a.js"), codeLines(200));
    expect((await runPrSize({ limit: "200" })).res.over).toBe(false);
    fs.writeFileSync(path.join(dir, "src", "a.js"), codeLines(201));
    const over = await runPrSize({ limit: "200" });
    expect(over.res.over).toBe(true);
    expect(over.out).toContain("adds 201 net line(s) of code against main, over the limit of 200");
  });
});

describe("review gate size check and policy gate with language factors", () => {
  let dir;
  const cwd0 = process.cwd();
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { env: isolatedGitEnv() });
  const stageSwift = (codeCount, testCount = 2) => {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "App.swift"), codeLines(codeCount));
    fs.writeFileSync(path.join(dir, "tests", "AppTests.swift"), codeLines(testCount));
    git("add", "src/App.swift", "tests/AppTests.swift");
    seedRagLedger(dir, ["src/App.swift", "tests/AppTests.swift"]);
  };
  const runGate = async (config, flags = { staged: true }) => {
    const logs = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
    const r = await reviewGateCommand({ config: { projectDir: dir, ...config }, flags });
    spy.mockRestore();
    return { r, said: logs.join("\n") };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-gate-lang-"));
    git("init", "-q");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    fs.writeFileSync(path.join(dir, "seed.txt"), "base\n");
    git("add", "seed.txt");
    git("commit", "-qm", "base");
    process.chdir(dir);
    reviewMock.mockResolvedValue({ verdict: "approved", reviewer: "codex", diffHash: "abc123456789" });
  });
  afterEach(() => {
    process.chdir(cwd0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("approves 340 Swift code lines (170 budget) with block, informs both numbers, and rejects 420 (210 budget)", async () => {
    stageSwift(340);
    const band = await runGate({ method_gates: { pr_size: "block", pr_size_warn: 150 } });
    expect(band.r.verdict).toBe("approved");
    expect(band.said).toMatch(/\b340\b/);
    expect(band.said).toMatch(/\b170\b/);

    stageSwift(420);
    const blocked = await runGate({ method_gates: { pr_size: "block", pr_size_warn: 150 } });
    expect(blocked.r).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    expect(blocked.said).toMatch(/\b420\b/);
    expect(blocked.said).toMatch(/\b210\b/);

    const warned = await runGate({ method_gates: { pr_size: "warn", pr_size_warn: 150 } });
    expect(warned.r.verdict).toBe("approved");
    expect(warned.said).toMatch(/\b420\b/);
    expect(warned.said).toMatch(/\b210\b/);
  });

  it("uses method_gates.pr_size_max as the base and weights Swift tests against the 400 test limit", async () => {
    stageSwift(200);
    expect((await runGate({ method_gates: { pr_size: "block", pr_size_max: 100 } })).r.verdict).toBe("approved");

    stageSwift(202);
    const overMax = await runGate({ method_gates: { pr_size: "block", pr_size_max: 100 } });
    expect(overMax.r).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    expect(overMax.said).toMatch(/\b202\b/);
    expect(overMax.said).toMatch(/\b101\b/);

    stageSwift(10, 800);
    expect((await runGate({ method_gates: { pr_size: "block" } })).r.verdict).toBe("approved");

    stageSwift(10, 802);
    const overTests = await runGate({ method_gates: { pr_size: "block" } });
    expect(overTests.r).toMatchObject({ verdict: "rejected", reviewer: "pr-size" });
    expect(overTests.said).toMatch(/\b802\b/);
    expect(overTests.said).toMatch(/\b401\b/);
  });

  it("policy gate diff-threshold in reviewGateCommand judges weighted Swift lines and names both numbers on deny", async () => {
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".karajan", "policy.yml"),
      "version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: 200, enforcement: deny }\n",
    );
    stageSwift(350);
    expect((await runGate({ method_gates: { pr_size: "warn" } })).r.verdict).toBe("approved");

    stageSwift(450);
    const denied = await runGate({ method_gates: { pr_size: "warn" } });
    expect(denied.r).toMatchObject({ verdict: "rejected", reviewer: "policy" });
    expect(denied.said).toMatch(/\b450\b/);
    expect(denied.said).toMatch(/\b225\b/);
  });

  // HU-5749 (ADR 0083): on --range the policy max binds each commit, as the size gate does, and the denial names its lines.
  it("policy gate on --range judges each commit's weighed lines, never the range's sum", async () => {
    fs.mkdirSync(path.join(dir, ".karajan"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".karajan", "policy.yml"), "version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: 200, enforcement: deny }\n");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const head = () => git("rev-parse", "HEAD").toString().trim();
    const commit = (file, count) => {
      fs.writeFileSync(path.join(dir, "src", file), codeLines(count));
      git("add", "src");
      git("commit", "-qm", `${file} ${count}`);
    };

    const twoOf120 = head();
    commit("a.js", 120);
    commit("b.js", 120);
    seedRagLedger(dir, ["src/a.js", "src/b.js"]);
    expect((await runGate({}, { range: `${twoOf120}..HEAD` })).r).toMatchObject({ verdict: "approved", reviewer: "codex" });

    // 500 Swift lines weigh 250; the next commit shrinks the range's sum to 200 (100 weighed), under the max.
    const shrunk = head();
    commit("App.swift", 500);
    commit("App.swift", 200);
    const denied = await runGate({}, { range: `${shrunk}..HEAD` });
    expect(denied.r).toMatchObject({ verdict: "rejected", reviewer: "policy" });
    expect(denied.r.issues[0].description).toMatch(/net_lines_added=250\b.*\b500 raw net lines of code weigh 250\b/);
  });
});

describe("kj policy check diff-threshold with language factors", () => {
  const policyYaml = (max = 200) => `version: 1\ninvariants:\n  - { id: loc-budget, kind: diff-threshold, metric: net_lines_added, max: ${max}, enforcement: deny }\n`;
  const runCheck = async ({ files, numstat, max = 200, flags = {} }) => {
    const log = makeLogger();
    const gitFn = async (args) => (args.includes("--name-only") ? `${files.join("\n")}\n` : numstat);
    const code = await policyCommand({ action: "check", config: { projectDir: "/p" }, logger: log, flags, deps: { readFile: () => policyYaml(max), gitFn } });
    return { code, lines: log.lines, out: log.lines.join("\n") };
  };

  it("passes 350 Swift lines (175 budget) under max 200 and denies 450 (225 budget) naming both numbers", async () => {
    const ok = await runCheck({ files: ["src/App.swift"], numstat: "350\t0\tsrc/App.swift\n", flags: { strict: true, json: true } });
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.lines.at(-1)).violations).toEqual([]);

    const denyJson = await runCheck({ files: ["src/App.swift"], numstat: "450\t0\tsrc/App.swift\n", flags: { strict: true, json: true } });
    expect(denyJson.code).toBe(2);
    const [v] = JSON.parse(denyJson.lines.at(-1)).violations;
    expect(v.rule_id).toBe("loc-budget");
    expect(v.reason).toMatch(/\b450\b/);
    expect(v.reason).toMatch(/\b225\b/);

    const denyText = await runCheck({ files: ["src/App.swift"], numstat: "450\t0\tsrc/App.swift\n", flags: { strict: true } });
    expect(denyText.code).toBe(2);
    expect(denyText.out).toMatch(/\b450\b/);
    expect(denyText.out).toMatch(/\b225\b/);
  });

  it("uses custom policy max as the base and weights mixed-language diffs", async () => {
    expect((await runCheck({ files: ["src/App.swift"], numstat: "200\t0\tsrc/App.swift\n", max: 100, flags: { strict: true } })).code).toBe(0);
    const customOver = await runCheck({ files: ["src/App.swift"], numstat: "202\t0\tsrc/App.swift\n", max: 100, flags: { strict: true } });
    expect(customOver.code).toBe(2);
    expect(customOver.out).toMatch(/\b202\b/);
    expect(customOver.out).toMatch(/\b101\b/);

    expect((await runCheck({ files: ["src/a.js", "src/B.swift"], numstat: "100\t0\tsrc/a.js\n200\t0\tsrc/B.swift\n", flags: { strict: true } })).code).toBe(0);
    const mixedOver = await runCheck({ files: ["src/a.js", "src/B.swift"], numstat: "100\t0\tsrc/a.js\n202\t0\tsrc/B.swift\n", flags: { strict: true } });
    expect(mixedOver.code).toBe(2);
    expect(mixedOver.out).toMatch(/\b302\b/);
    expect(mixedOver.out).toMatch(/\b201\b/);
  });

  it("keeps today's exact numbers for a JS-only diff", async () => {
    const jsOver = await runCheck({ files: ["src/a.js"], numstat: "250\t0\tsrc/a.js\n", flags: { strict: true, json: true } });
    expect(jsOver.code).toBe(2);
    const [v] = JSON.parse(jsOver.lines.at(-1)).violations;
    expect(v.reason).toContain("250");
    expect(v.reason).toContain("200");
  });
});
