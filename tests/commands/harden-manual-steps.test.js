// HU-5471 (ADR 0075): kj harden ends by naming the two manual steps of a hardened repo
// (agent token without admin, ADR 0037; Actions event policy allowing pull_request_target),
// each with its link and how kj confirms it. kj init shows the same lines.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn(async () => {}) }));
vi.mock("../../packages/ai-trash/src/install.js", () => ({ migrateGlobalHook: vi.fn(async () => ({ mutated: false, path: "" })) }));

import { hardenCommand } from "../../src/commands/harden.js";
import { initCommand } from "../../src/commands/init.js";
import { runCommand } from "../../src/utils/process.js";

const PAT_LINK = /github\.com\/settings\/personal-access-tokens/i;
const ACME_ACTIONS_LINK = /github\.com\/acme\/app\/settings\/actions/i;
const CONFIRMS_BY_RUNS = /workflow\s+runs?|confirm\w*[^\n]*\bruns?\b|verif\w*[^\n]*\bruns?\b|\bruns?\b[^\n]*confirm\w*/i;
const PRE_END_LINE = /core\.hooksPath set|• host sandbox|• event policy: could not read it/;
const FETCH_OK = async () => ({ ok: true, json: async () => ({ versions: {} }) });

const dirs = [];
const tempDir = (prefix) => { const dir = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(dir); return dir; };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "pipe", encoding: "utf8" });
const infoLines = (spy) => spy.mock.calls.flatMap(([line]) => String(line).split("\n"));

const makeRepo = ({ remote = "git@github.com:acme/app.git" } = {}) => {
  const dir = tempDir("kj-manual-steps-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(path.join(dir, "README.md"), "hi\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "--no-verify", "-m", "chore: seed");
  if (remote) git(dir, "remote", "add", "origin", remote);
  return dir;
};

const trailingLines = (lines) => {
  const idx = lines.findLastIndex((line) => PRE_END_LINE.test(line));
  const rest = idx < 0 ? [] : lines.slice(idx + 1);
  const first = rest.findIndex((line) => line.trim().length > 0);
  const last = rest.findLastIndex((line) => line.trim().length > 0);
  return first < 0 ? [] : rest.slice(first, last + 1);
};

const runHarden = async (projectDir, opts = {}) => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const res = await hardenCommand({ projectDir, profile: "standard", guidelines: false, fetchFn: FETCH_OK, logger, ...opts });
  const lines = infoLines(logger.info);
  return { res, lines, tail: trailingLines(lines) };
};

beforeEach(() => {
  const home = tempDir("kj-manual-home-");
  writeFileSync(path.join(home, "kj.config.yml"), "coder: claude\nreviewer: codex\n");
  vi.stubEnv("KARAJAN_HOME", home);
  vi.stubEnv("ATRIL_USER_ROOT", path.join(home, "no-user-store"));
  vi.stubGlobal("fetch", vi.fn(FETCH_OK));
  runCommand.mockImplementation(async (bin, args = []) => {
    if (bin === "git") {
      try { return { exitCode: 0, stdout: execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" }; }
      catch (err) { return { exitCode: err.status ?? 1, stdout: "", stderr: String(err.stderr ?? err.message) }; }
    }
    if (bin === "gh" && args[1] === "repos/acme/app") return { exitCode: 0, stdout: JSON.stringify({ visibility: "public" }), stderr: "" };
    if (bin === "gh" && args[1]?.includes("/actions/runs")) return { exitCode: 0, stdout: JSON.stringify({ workflow_runs: [] }), stderr: "" };
    return { exitCode: 1, stdout: "", stderr: "HTTP 403" };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe("hardened repo manual steps (HU-5471, ADR 0075)", () => {
  it("kj harden ends by naming the two manual steps, each with its link and how kj confirms it", async () => {
    const { res, tail } = await runHarden(makeRepo());
    const text = tail.join("\n");
    const patIdx = tail.findIndex((line) => PAT_LINK.test(line));
    const policyIdx = tail.findIndex((line) => ACME_ACTIONS_LINK.test(line));
    expect(res.ok).toBe(true);
    expect(tail.length).toBeGreaterThanOrEqual(2);
    expect(patIdx).toBeGreaterThanOrEqual(0);
    expect(policyIdx).toBeGreaterThanOrEqual(0);
    expect(patIdx).not.toBe(policyIdx);
    expect(text).toMatch(/token/i);
    expect(text).toMatch(/without\s+admin|no\s+admin|non-admin/i);
    expect(text).toMatch(/kj doctor/i);
    expect(text).toMatch(/event\s+policy/i);
    expect(text).toMatch(/pull_request_target/);
    expect(text).toMatch(CONFIRMS_BY_RUNS);
  });

  it("kj harden still names both manual steps without a GitHub remote, with no undefined or null", async () => {
    const { tail } = await runHarden(makeRepo({ remote: null }));
    const text = tail.join("\n");
    expect(text).toMatch(PAT_LINK);
    expect(text).toMatch(/kj doctor/i);
    expect(text).toMatch(/pull_request_target/);
    expect(text).toMatch(/github\.com\/.*settings\/actions|docs\.github\.com/i);
    expect(text).toMatch(CONFIRMS_BY_RUNS);
    expect(text).not.toMatch(/\b(undefined|null)\b/);
  });

  it("kj harden --json keeps its output parseable JSON without appending manual-step text", async () => {
    const { lines } = await runHarden(makeRepo(), { ci: false, json: true });
    expect(JSON.parse(lines.at(-1))).toMatchObject({ ok: true });
    expect(lines.join("\n")).not.toMatch(PAT_LINK);
  });

  it("kj init shows the exact same manual-step lines as kj harden, once", async () => {
    const { tail: manualLines } = await runHarden(makeRepo());
    const initLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.spyOn(process, "cwd").mockReturnValue(makeRepo());
    await initCommand({ logger: initLogger, flags: { noInteractive: true, ollama: false, sonar: false, rtk: false, squeezr: false, qmd: false, rulesync: false } });
    const initOut = infoLines(initLogger.info);
    expect(manualLines.length).toBeGreaterThanOrEqual(2);
    const start = initOut.indexOf(manualLines[0]);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(initOut.slice(start, start + manualLines.length)).toEqual(manualLines);
    expect(initOut.filter((line) => PAT_LINK.test(line))).toHaveLength(1);
    expect(initOut.filter((line) => ACME_ACTIONS_LINK.test(line))).toHaveLength(1);
  });
});
