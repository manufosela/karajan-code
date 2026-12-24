import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { installSentinelHooks } from "../../src/harden/sentinel-hooks.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
const KJ_HOOK = fileURLToPath(new URL("../../bin/kj-hook.js", import.meta.url));
const CARD = "HU-7";
const TEST = 'import { it, expect } from "vitest";\nit("MARKER_TEST", () => expect(1).toBe(1));\n';
let bin, dir;
const cleanEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && !["CLAUDE_PROJECT_DIR", "KJ_POLICY_ROLE", "KJ_CARD", "KJ_SENTINEL_OFF"].includes(key))),
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  ...extra,
});
const git = (...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, env: cleanEnv(), stdio: "ignore" });
const hook = (guard, payload, extra) => spawnSync(process.execPath, [KJ_HOOK, guard], {
  cwd: dir, input: JSON.stringify(payload), encoding: "utf8", env: cleanEnv({ CLAUDE_PROJECT_DIR: dir, ...extra }),
});
const contract = (card = CARD) => {
  const contractDir = path.join(dir, ".karajan", "harness", "test-contract");
  fs.mkdirSync(contractDir, { recursive: true });
  fs.writeFileSync(path.join(contractDir, `${card}.json`), JSON.stringify({
    card, ranBy: "codex", red: "verified", files: [{ path: "tests/example.test.js", sha256: createHash("sha256").update(TEST).digest("hex") }],
  }));
};
const endTurn = (env) => {
  const file = path.join(dir, "src", "extra.js");
  fs.writeFileSync(file, 'export const MARKER_SOURCE = 1;\n');
  hook("posttooluse", { session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: file } }, env);
  return hook("stop", { session_id: "s1", cwd: dir }, env);
};

beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6091-bin-"));
  fs.writeFileSync(path.join(bin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
});
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu6091-stop-")));
  fs.mkdirSync(path.join(dir, "src"));
  fs.mkdirSync(path.join(dir, "tests"));
  fs.writeFileSync(path.join(dir, "src", "base.js"), "export const MARKER_BASE = 0;\n");
  fs.writeFileSync(path.join(dir, "tests", "example.test.js"), TEST);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", "feat/KJC-TSK-2042-slug");
  installSentinelHooks({ projectDir: dir, logger: { info() {}, warn() {}, error() {} } });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("stop gate card identity (HU-6091)", () => {
  it("does not ask the coder for tests when its card has a contract and the branch uses another tracker", () => {
    contract();
    const result = endTurn({ KJ_POLICY_ROLE: "coder", KJ_CARD: CARD });
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/sin tocar un solo test|escribe o actualiza el test|write (?:a |or update )?tests?|kj test\b.*--retry|ningun test|los tests son del tester/i);
  });
  it("asks the coder for a test when its explicit card has no contract even if the branch card does", () => {
    contract("KJC-TSK-2042");
    const result = endTurn({ KJ_POLICY_ROLE: "coder", KJ_CARD: CARD });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/sin tocar un solo test/);
  });
  it("asks a host session for a test even with an explicit card and its contract", () => {
    contract();
    const result = endTurn({ KJ_CARD: CARD });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/sin tocar un solo test/);
  });
  it("falls back to the branch card for a coder with no explicit card", () => {
    contract("KJC-TSK-2042");
    const result = endTurn({ KJ_POLICY_ROLE: "coder" });
    expect(result.status).toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/sin tocar un solo test|escribe o actualiza el test|write (?:a |or update )?tests?/i);
  });
  it.each(["../test-contract/HU-7", "HU-7/../HU-7"])("does not resolve path-like card %s to a contract", (invalidCard) => {
    contract();
    fs.mkdirSync(path.join(dir, ".karajan", "harness", "test-contract", "HU-7"));
    const result = endTurn({ KJ_POLICY_ROLE: "coder", KJ_CARD: invalidCard });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/sin tocar un solo test/);
  });
});
