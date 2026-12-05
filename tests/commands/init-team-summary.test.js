// HU-5411: in a team repo, `kj init` sums up in one line the steps that found everything in place
// (already installed, already present), while a repo without `.karajan` keeps today's output.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/process.js", () => ({ runCommand: vi.fn() }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn(async () => {}) }));
vi.mock("../../packages/ai-trash/src/install.js", () => ({ migrateGlobalHook: vi.fn(async () => ({ mutated: false, path: "" })) }));

import { initCommand } from "../../src/commands/init.js";
import { installKarajanCommands } from "../../src/commands/init-atril.js";
import { runCommand } from "../../src/utils/process.js";
import { projectSlug } from "../../src/utils/qmd-collection.js";

const dirs = [];
const tempDir = (prefix) => { const dir = mkdtempSync(path.join(tmpdir(), prefix)); dirs.push(dir); return dir; };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdio: "ignore" });
const write = (root, rel, body = "x\n") => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), body); };

const makeRepo = ({ team }) => {
  const dir = tempDir("kj-init-summary-");
  git(dir, "init", "-q", "-b", "main");
  write(dir, "docs/guide.md", "# guide\n");
  if (team) {
    for (const [rel, body] of [[".karajan/policy.yml", "version: 1\n"], [".karajan/review-gate", "enabled\n"], [".karajan/review-rules.md", "# rules\n"], [".karajan/coder-rules.md", "# coder\n"]]) write(dir, rel, body);
    installKarajanCommands({ projectDir: dir, logger: { info: () => {}, warn: () => {} }, env: process.env, offerRulesync: false });
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-verify", "-m", "chore: seed");
  return dir;
};

const stubTools = (dir, { rtkInstalled = true, qmdCollectionPresent = true } = {}) => {
  let hasRtk = rtkInstalled;
  const slug = projectSlug(dir);
  runCommand.mockImplementation(async (bin, args = []) => {
    if (bin === "rtk" && args[0] === "--version") return hasRtk ? { exitCode: 0, stdout: "rtk 0.31.0\n", stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
    if (bin === "sh") { hasRtk = true; return { exitCode: 0, stdout: "", stderr: "" }; }
    if (bin === "squeezr" && args[0] === "--version") return { exitCode: 0, stdout: "squeezr 1.46.3\n", stderr: "" };
    if (bin === "qmd" && args[0] === "--version") return { exitCode: 0, stdout: "1.2.3\n", stderr: "" };
    if (bin === "qmd" && args[0] === "collection" && args[1] === "list") return { exitCode: 0, stdout: qmdCollectionPresent ? `${slug}-docs (qmd://docs)\n` : "", stderr: "" };
    if (bin === "qmd" && args[0] === "collection" && args[1] === "add") return { exitCode: 0, stdout: "", stderr: "" };
    return { exitCode: 1, stdout: "", stderr: "" };
  });
};

const runInitIn = async (dir) => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  await initCommand({ logger, flags: { noInteractive: true, ollama: false, sonar: false, harden: false, rulesync: false } });
  return logger.info.mock.calls.map(([line]) => String(line));
};

beforeEach(() => {
  const home = tempDir("kj-init-home-");
  write(home, "kj.config.yml", "coder: claude\nreviewer: codex\n");
  vi.stubEnv("KARAJAN_HOME", home);
  vi.stubEnv("ATRIL_USER_ROOT", path.join(home, "no-user-store"));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })); });

describe("kj init no-op summary in a team repo (HU-5411)", () => {
  it("sums up already-installed and already-present steps in one line instead of one line each", async () => {
    const dir = makeRepo({ team: true });
    stubTools(dir);
    const lines = await runInitIn(dir);
    for (const pattern of [/^kj: 0 Karajan command\(s\) installed/, /^RTK\b.*detected\.$/, /^Squeezr\b.*detected\.$/, /^QMD\b.*detected\.$/, /^QMD: \d+ collection\(s\) already present/]) {
      expect(lines).not.toContainEqual(expect.stringMatching(pattern));
    }
    const summary = lines.filter((line) => /\b(rtk|squeezr|qmd)\b/i.test(line));
    expect(summary).toHaveLength(1);
    for (const step of [/\brtk\b/i, /\bsqueezr\b/i, /\bqmd\b/i, /command|atril/i]) expect(summary[0]).toMatch(step);
  });

  it("still reports steps that did work and sums up only the steps that did nothing", async () => {
    const dir = makeRepo({ team: true });
    stubTools(dir, { rtkInstalled: false, qmdCollectionPresent: false });
    const lines = await runInitIn(dir);
    expect(lines).toContain("RTK rtk 0.31.0 installed successfully.");
    expect(lines).toContainEqual(expect.stringMatching(/^QMD: registered 1 collection\(s\):/));
    for (const pattern of [/^kj: 0 Karajan command\(s\) installed/, /^Squeezr\b.*detected\.$/, /^QMD\b.*detected\.$/]) {
      expect(lines).not.toContainEqual(expect.stringMatching(pattern));
    }
    const summary = lines.filter((line) => /\bsqueezr\b/i.test(line));
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatch(/\bqmd\b/i);
    expect(summary[0]).toMatch(/command|atril/i);
    expect(summary[0]).not.toMatch(/\brtk\b/i);
  });

  it("keeps today's per-step output in a repo without .karajan", async () => {
    const dir = makeRepo({ team: false });
    stubTools(dir);
    const lines = await runInitIn(dir);
    expect(lines).toEqual(expect.arrayContaining([
      "RTK rtk 0.31.0 detected.",
      "Squeezr 1.46.3 detected.",
      "QMD 1.2.3 detected.",
      "QMD: 1 collection(s) already present, skipped.",
      expect.stringMatching(/^kj: \d+ Karajan command\(s\) installed in \.karajan\/commands, on demand/),
    ]));
    expect(lines.some((line) => /\brtk\b/i.test(line) && /\bsqueezr\b/i.test(line) && /\bqmd\b/i.test(line))).toBe(false);
  });
});
