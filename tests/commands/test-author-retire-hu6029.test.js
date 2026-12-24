import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { registerPipeline } from "../../src/cli/register-pipeline.js";
import { testAuthorCommand } from "../../src/commands/test-author.js";
import { saveVerdict } from "../../src/review/verdict-store.js";
import { appendCardEvent } from "../../src/hu/card-events.js";
import { createNoopLoggerWithContext } from "../_fixtures/loggers.js";
import { isolatedGitEnv } from "../_helpers/isolated-git.js";

const CARD = "HU-6029", OLD = "tests/old.test.js", OTHER = "tests/other.test.js", NEW = "tests/new.test.js", FIXTURE = "tests/fixtures/old.json";
const BODY = "import { it, expect } from 'vitest';\nit('MARKER_RED', () => expect(1).toBe(2));\n";
const CONTRACT = `.karajan/harness/test-contract/${CARD}.json`;
let dir, logger, previousExit;
const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), body); };
const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args], { encoding: "utf8", env: isolatedGitEnv() });
const readContract = () => JSON.parse(fs.readFileSync(path.join(dir, CONTRACT), "utf8"));
const remove = (...files) => files.forEach((f) => fs.rmSync(path.join(dir, f)));
const deps = (action) => ({
  resolveCardContext: vi.fn(async () => ({ huId: CARD, title: "MARKER_CARD", acceptanceTests: [{ type: "gherkin", content: "Given MARKER_AC" }] })),
  assertAgentsAvailable: vi.fn(), takeCard: vi.fn(), resolveRagContext: vi.fn(async () => null), pinnedCommands: vi.fn(async () => ({})),
  createAgent: vi.fn(() => ({ runTask: vi.fn(async () => { action(); return { ok: true, provider: "agy" }; }) })),
  runTestFiles: vi.fn(({ args, cwd }) => {
    const output = args.find((a) => a.startsWith("--outputFile=")).slice(13);
    const files = args.filter((a) => a.endsWith(".test.js"));
    fs.writeFileSync(output, JSON.stringify({ testResults: files.map((f) => ({ name: path.join(cwd, f), status: "failed", assertionResults: [{ status: "failed", failureMessages: ["AssertionError: MARKER_RED"] }] })) }));
    return { exitCode: 1, output: "" };
  }),
});
const run = (d, flags = {}) => testAuthorCommand({ config: { projectDir: dir, coder: "claude", roles: { coder: { provider: "claude" }, solomon: { provider: "agy" } }, development: { methodology: "tdd" }, link: { session_count: false } }, logger, flags: { card: CARD, base: "main", ...flags }, deps: d });
const seedRetry = (retired = []) => {
  put(NEW, BODY);
  put(CONTRACT, JSON.stringify({ card: CARD, red: "verified", files: [{ path: NEW, sha256: createHash("sha256").update(BODY).digest("hex") }], retired }));
  put("src/feature.js", "export const MARKER_CODE = 2;\n");
  const note = path.join(dir, ".karajan", "finding.txt");
  fs.writeFileSync(note, "MARKER_FINDING");
  return note;
};

beforeEach(() => {
  previousExit = process.exitCode; process.exitCode = undefined;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-retire-")));
  logger = createNoopLoggerWithContext();
  git("init", "-q", "-b", "main");
  put(".gitignore", ".karajan/\n"); put("package.json", JSON.stringify({ devDependencies: { vitest: "^4" } }));
  put(OLD, BODY); put(OTHER, BODY); put(FIXTURE, "{}"); put("src/feature.js", "export const MARKER_CODE = 1;\n");
  git("add", "-A"); git("commit", "-qm", "base"); git("checkout", "-qb", "feat/HU-6029");
});
afterEach(() => { process.exitCode = previousExit; fs.rmSync(dir, { recursive: true, force: true }); });

describe("HU-6029 tester retirements", () => {
  it("exposes a repeatable --retire option", () => {
    const program = new Command(); registerPipeline(program, { pkgVersion: "0.0.0" });
    const command = program.commands.find((c) => c.name() === "test");
    command.parseOptions(["--retire", OLD, "--retire", OTHER]);
    expect(command.opts().retire).toEqual([OLD, OTHER]);
  });
  it("records a declared deletion on the first run", async () => {
    const result = await run(deps(() => { remove(OLD); put(NEW, BODY); }), { retire: [OLD] });
    expect(result).toMatchObject({ ok: true, retired: [OLD], red: "verified" });
    expect(readContract().retired).toEqual([OLD]);
    expect(readContract().files.map((f) => f.path)).toContain(NEW);
  });
  it("records a declared deletion on retry over the coder's tree", async () => {
    const taskFile = seedRetry();
    const result = await run(deps(() => { remove(OLD); put(NEW, `${BODY}// MARKER_RETRY\n`); }), { retry: true, taskFile, retire: [OLD] });
    expect(result).toMatchObject({ ok: true, retired: [OLD] });
    expect(readContract().retired).toEqual([OLD]);
    expect(fs.readFileSync(path.join(dir, "src/feature.js"), "utf8")).toContain("MARKER_CODE = 2");
  });
  it.each([[[]], [[OLD]]])("refuses an undeclared deletion alongside declarations %j", async (retire) => {
    const result = await run(deps(() => { if (retire.length) remove(OLD); remove(OTHER); put(NEW, BODY); }), { retire });
    expect(result.ok).toBe(false); expect(result.error).toContain(OTHER); expect(result.error).toContain("--retire");
  });
  it.each(["tests/missing.test.js", "src/feature.js", "../outside.test.js"])("refuses invalid path %s before the tester starts", async (invalid) => {
    const d = deps(() => put(NEW, BODY)); const result = await run(d, { retire: [invalid] });
    expect(result.ok).toBe(false); expect(result.error).toContain(invalid); expect(d.createAgent).not.toHaveBeenCalled();
  });
  it("refuses production code under src/test before the tester starts", async () => {
    const file = "src/test/contract.js"; put(file, "export const MARKER_CODE = 1;\n"); git("add", file); git("commit", "-qm", "production file"); git("branch", "-f", "main", "HEAD");
    const d = deps(() => put(NEW, BODY)); const result = await run(d, { retire: [file] });
    expect(result.ok).toBe(false); expect(result.error).toContain(file); expect(result.error).toContain("--retire");
    expect(d.createAgent).not.toHaveBeenCalled();
  });
  it("does not allow a coder's request to retire production code under src/test", async () => {
    const file = "src/test/contract.js"; put(file, "export const MARKER_CODE = 1;\n"); git("add", file); git("commit", "-qm", "production file"); git("branch", "-f", "main", "HEAD");
    const taskFile = seedRetry();
    appendCardEvent(dir, CARD, { testRequest: { files: [], asked: [{ file, why: "MARKER_REASON" }] } });
    const d = deps(() => { remove(file); put(NEW, `${BODY}// MARKER_RETRY\n`); });
    const result = await run(d, { retry: true, cycle: true, taskFile });
    expect(logger.warn.mock.calls.flat().join("\n")).toContain(file);
    expect(result.ok).toBe(false); expect(result.error).toContain(file);
  });
  it("does not record a declared file the tester kept", async () => {
    const result = await run(deps(() => put(NEW, BODY)), { retire: [OLD] });
    expect(result.ok).toBe(true); expect(readContract().retired ?? []).not.toContain(OLD);
  });
  it("accepts a declared fixture retired with its test", async () => {
    const result = await run(deps(() => { remove(OLD, FIXTURE); put(NEW, BODY); }), { retire: [OLD, FIXTURE] });
    expect(result.ok).toBe(true); expect(readContract().retired).toEqual(expect.arrayContaining([OLD, FIXTURE]));
  });
  it.each([false, true])("sends retired-file findings to the tester on retry (mixed: %s)", async (mixed) => {
    seedRetry([OLD]); remove(OLD); git("add", "-A");
    const issues = [{ id: "R-1", severity: "high", file: OLD, line: 1, description: "MARKER_RETIRED_FINDING" }];
    if (mixed) issues.push({ id: "R-2", severity: "high", file: NEW, line: 1, description: "MARKER_LIVE_FINDING" }, { id: "R-3", severity: "high", file: "src/feature.js", line: 1, description: "MARKER_CODE_FINDING" });
    await saveVerdict(dir, git("diff", "--cached"), { verdict: "rejected", reviewer: "codex", issues, unanchored: [] });
    const prompts = []; const d = deps(() => put(NEW, `${BODY}// MARKER_RETRY\n`));
    d.createAgent.mockReturnValue({ runTask: vi.fn(async ({ prompt }) => { prompts.push(prompt); put(NEW, `${BODY}// MARKER_RETRY\n`); return { ok: true, provider: "agy" }; }) });
    const result = await run(d, { retry: true });
    expect(result.ok).toBe(true);
    expect(prompts[0]).toContain("MARKER_RETIRED_FINDING");
    if (mixed) { expect(prompts[0]).toContain("MARKER_LIVE_FINDING"); expect(prompts[0]).not.toContain("MARKER_CODE_FINDING"); }
  });
  it("rejects --drop of a retired path before starting the tester", async () => {
    const taskFile = seedRetry([OLD]); remove(OLD);
    const d = deps(() => {}); const result = await run(d, { retry: true, taskFile, drop: [OLD] });
    expect(result.ok).toBe(false); expect(result.error).toContain(OLD); expect(result.error).toContain("--drop");
    expect(d.createAgent).not.toHaveBeenCalled();
  });
});
