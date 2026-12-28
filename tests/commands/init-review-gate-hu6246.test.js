import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/commands/harden.js", () => ({ hardenCommand: vi.fn(async () => ({ ok: true })) }));
vi.mock("../../src/utils/agent-detect.js", async (orig) => ({ ...(await orig()), detectAvailableAgents: vi.fn(async () => []) }));
vi.mock("../../src/utils/wizard.js", () => ({ isTTY: vi.fn(() => false), createWizard: vi.fn() }));
vi.mock("../../src/commands/init-atril.js", () => ({ installKarajanCommands: vi.fn(() => ({ installed: 0, synced: false })) }));
vi.mock("../../src/utils/ai-trash.js", () => ({ setupAiTrash: vi.fn(async () => {}) }));
vi.mock("../../src/utils/rulesync-adopt.js", () => ({ offerRulesyncAdoption: vi.fn(async () => {}) }));
vi.mock("../../src/utils/telemetry.js", () => ({ buildTelemetryPayload: vi.fn(() => ({})), sendTelemetryEvent: vi.fn(async () => {}) }));

import { initCommand } from "../../src/commands/init.js";
import { hardenCommand } from "../../src/commands/harden.js";
import { bootstrapCommand } from "../../src/commands/bootstrap.js";
import { goCommand } from "../../src/commands/go.js";

const flags = { noInteractive: true, ollama: false, rtk: false, squeezr: false, qmd: false, sonar: false, rulesync: false };
let root, dir, previous;
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};
const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], { cwd: dir, encoding: "utf8" });
const pendingFiles = () => git("ls-files", "--others", "--ignored", "--exclude-standard", "--", ".karajan").trim().split("\n").filter((file) => {
  if (!file || !fs.statSync(path.join(dir, file)).isFile()) return false;
  const description = `${file} ${fs.readFileSync(path.join(dir, file), "utf8")}`;
  return /pending|not.run|not.installed/i.test(description) && /env|install|method|prepar/i.test(description);
});
const run = async (extra = {}) => {
  const lines = [];
  const record = (line) => lines.push(String(line));
  await initCommand({ logger: { info: record, warn: record, error: record, debug: record }, flags: { ...flags, ...extra } });
  return lines.join("\n");
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-init-gate-"));
  dir = path.join(root, "project");
  fs.mkdirSync(dir);
  previous = process.cwd();
  process.chdir(dir);
  vi.stubEnv("HOME", root);
  vi.stubEnv("KARAJAN_HOME", path.join(root, "home"));
  vi.stubEnv("ATRIL_USER_ROOT", path.join(root, "atril"));
  git("init", "-q", "-b", "main");
  write("README.md", "project\n");
  git("add", "README.md");
  git("commit", "-qm", "chore: initial");
  git("checkout", "-qb", "chore/hu6246");
});
afterEach(() => {
  process.exitCode = undefined;
  process.chdir(previous);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("HU-6246: init reports the actual review gate state", () => {
  it("with no harden, reports the gate off and how to enable it", async () => {
    const output = await run({ harden: false });
    expect(fs.existsSync(path.join(dir, ".karajan/review-gate"))).toBe(false);
    expect(output).toMatch(/review gate[^\n]*\boff\b/i);
    expect(output).toContain("kj review --install-gate");
    expect(output).not.toMatch(/every diff (?:is )?reviewed/i);
  });

  it("when harden leaves no hook, reports the declared gate and why it is not enforced", async () => {
    const output = await run();
    expect(fs.existsSync(path.join(dir, ".karajan/review-gate"))).toBe(true);
    expect(output).toMatch(/(?:not enforced|not active|\boff\b)/i);
    expect(output).toMatch(/pre-commit|hook/i);
    expect(output).not.toContain("Karajan is set up in this project");
  });

  it("returns one JSON object with the gate state when harden is skipped", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await run({ harden: false, json: true });
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ reviewGate: { on: false, reason: expect.any(String), command: expect.stringContaining("kj review --install-gate") } });
  });

  it("when git cannot create a repository, leaves the gate off and names the activation command", async () => {
    fs.rmSync(path.join(dir, ".git"), { recursive: true, force: true });
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    const output = await run();
    expect(fs.existsSync(path.join(dir, ".karajan/review-gate"))).toBe(false);
    expect(output).toMatch(/review gate[^\n]*\boff\b/i);
    expect(output).toContain("kj review --install-gate");
    expect(output).not.toMatch(/every diff (?:is )?reviewed/i);
  });

  it("in personal mode excludes the gate locally and reports that the hook cannot enforce it", async () => {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, "kj.config.yml"), "harden:\n  personal: true\n");
    const output = await run();
    expect(fs.existsSync(path.join(dir, ".karajan/review-gate"))).toBe(true);
    expect(git("check-ignore", ".karajan/review-gate").trim()).toBe(".karajan/review-gate");
    expect(fs.readFileSync(path.join(dir, ".git/info/exclude"), "utf8")).toMatch(/\.karajan\//);
    expect(fs.existsSync(path.join(dir, ".gitignore")) ? fs.readFileSync(path.join(dir, ".gitignore"), "utf8") : "").not.toMatch(/!\s*\.?\/?\.karajan\/review-gate/);
    expect(output).toMatch(/(?:off|not enforced|not active)/i);
    expect(output).toMatch(/(?:personal|not tracked|not in HEAD|excluded|not committed)/i);
  });

  it("preserves an existing untracked marker byte for byte across two runs", async () => {
    const marker = "MARKER_CUSTOM_HU6246\r\n\r\n";
    write(".karajan/review-gate", marker);
    await run();
    expect(fs.readFileSync(path.join(dir, ".karajan/review-gate"), "utf8")).toBe(marker);
    expect(pendingFiles()).toEqual([]);
    await run();
    expect(fs.readFileSync(path.join(dir, ".karajan/review-gate"), "utf8")).toBe(marker);
  });

  it("leaves an ignored pending installation after writing the marker", async () => {
    await run();
    const pending = pendingFiles();
    expect(pending.length).toBeGreaterThan(0);
    expect(git("status", "--porcelain", "--untracked-files=all")).not.toContain(pending[0]);
  });

  it("bootstrap runs env when its init leaves a pending installation", async () => {
    await run();
    const pending = pendingFiles();
    expect(pending.length).toBeGreaterThan(0);
    const saved = fs.readFileSync(path.join(dir, pending[0]));
    fs.rmSync(path.join(dir, ".karajan/kj.config.yml"), { force: true });
    fs.rmSync(path.join(dir, ".karajan/review-gate"));
    fs.rmSync(path.join(dir, pending[0]));
    const init = vi.fn(async () => { write(".karajan/review-gate", "enabled\n"); write(pending[0], saved); return {}; });
    const env = vi.fn(async () => ({ exitCode: 3 }));
    await bootstrapCommand({ config: { projectDir: dir }, logger: { info: vi.fn(), error: vi.fn() }, deps: { init, env } });
    expect(init).toHaveBeenCalledOnce();
    expect(env).toHaveBeenCalledOnce();
  });

  it.each([true, false])("go prepares the project only when init left a pending installation: %s", async (pending) => {
    if (!pending) write(".karajan/review-gate", "enabled\n");
    await run();
    if (pending) expect(pendingFiles().length).toBeGreaterThan(0);
    const bootstrap = vi.fn(async () => ({ ok: true, steps: [] }));
    await goCommand({ config: { projectDir: dir, hu_board: { enabled: false } }, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, deps: {
      bootstrap, detect: async () => [{ name: "claude", label: "Claude", installed: true, authenticated: true }], launch: async () => 0,
    } });
    expect(bootstrap).toHaveBeenCalledTimes(pending ? 1 : 0);
  });

  it("explains that the base branch prevented the contract commit and gives the commit command", async () => {
    git("checkout", "-q", "main");
    const hook = path.join(dir, ".git/hooks/pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nkj review --check || exit\n", { mode: 0o755 });
    vi.mocked(hardenCommand).mockResolvedValueOnce({ ok: true, contract: { committed: false, reason: "base branch main" } });
    const output = await run();
    expect(output).toMatch(/base branch|branch main/i);
    expect(output).toMatch(/git commit/i);
    expect(output).not.toMatch(/run `kj harden`/i);
  });

  it("leaves tracked team governance and gitignore untouched when the team has no gate", async () => {
    write(".karajan/policy.yml", "version: 1\n# MARKER_TEAM_HU6246\n");
    write(".gitignore", ".karajan/\n# MARKER_IGNORE_HU6246\n");
    git("add", "-f", ".karajan/policy.yml", ".gitignore");
    git("commit", "-qm", "chore: team governance");
    const output = await run();
    expect(git("diff", "--", ".karajan/policy.yml", ".gitignore")).toBe("");
    expect(fs.existsSync(path.join(dir, ".karajan/review-gate"))).toBe(false);
    expect(output).toMatch(/review gate[^\n]*\boff\b/i);
    expect(output).toContain("kj review --install-gate");
  });
});
