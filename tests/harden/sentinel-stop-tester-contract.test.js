// HU-5949 (ADR 0090): with a tester contract, kj code's coder session (KJ_POLICY_ROLE=coder) is not
// blocked at end of turn and is never asked to write a test; host or contractless sessions keep blocking.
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
const SILENT = { info: () => {}, warn: () => {}, error: () => {} };
const CARD_ID = "HU-5949";
const SUM_SRC = "export function sum(a, b) {\n  return a + b;\n}\n";
const SUM_TEST = "import { expect, it } from \"vitest\";\nimport { sum } from \"../src/sum.js\";\nit(\"adds\", () => {\n  expect(sum(1, 2)).toBe(3);\n});\n";

let treeKjBin;

const sha = (body) => createHash("sha256").update(body).digest("hex");

// HU-6110: inside kj code the suite inherits the coder's card (KJ_CARD) and the mark that git's diff format is already pinned.
const INHERITED = new Set(["CLAUDE_PROJECT_DIR", "KJ_POLICY_ROLE", "KJ_SENTINEL_OFF", "KJ_CARD", "KJ_GIT_DIFF_PINNED"]);
const cleanEnv = (extra = {}) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_") && !INHERITED.has(k)));
  return { ...env, PATH: `${treeKjBin}${path.delimiter}${process.env.PATH ?? ""}`, ...extra };
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: cleanEnv(),
  });

const runHook = (projectDir, guard, payload, extraEnv = {}) =>
  spawnSync(process.execPath, [KJ_HOOK, guard], {
    cwd: projectDir,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: cleanEnv({ CLAUDE_PROJECT_DIR: projectDir, ...extraEnv }),
  });

beforeAll(() => {
  treeKjBin = fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5949-bin-"));
  fs.writeFileSync(path.join(treeKjBin, "kj"), `#!/bin/sh\nexec "${process.execPath}" "${KJ_BIN}" "$@"\n`, { mode: 0o755 });
});

afterAll(() => fs.rmSync(treeKjBin, { recursive: true, force: true }));

describe("stop gate end-of-turn notice with a tester contract (HU-5949)", () => {
  let dir;

  const recordContract = () => {
    const contractDir = path.join(dir, ".karajan", "harness", "test-contract");
    fs.mkdirSync(contractDir, { recursive: true });
    fs.writeFileSync(
      path.join(contractDir, `${CARD_ID}.json`),
      JSON.stringify({ card: CARD_ID, ranBy: "codex", red: "verified", files: [{ path: "tests/sum.test.js", sha256: sha(SUM_TEST) }] }),
    );
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kj-hu5949-stop-")));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "sum.js"), SUM_SRC);
    fs.writeFileSync(path.join(dir, "tests", "sum.test.js"), SUM_TEST);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    git(dir, "checkout", "-q", "-b", `fix/${CARD_ID}-demo`);
    installSentinelHooks({ projectDir: dir, logger: SILENT });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("when kj code's coder adds a new export without a test under a tester contract, does not block the turn and requests no test", () => {
    recordContract();
    const extraFile = path.join(dir, "src", "extra.js");
    fs.writeFileSync(extraFile, "export function formatGap() {\n  return \"MARKER_NEW_EXPORT_HU5949\";\n}\n");
    runHook(dir, "posttooluse", { session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: extraFile } }, { KJ_POLICY_ROLE: "coder" });
    const res = runHook(dir, "stop", { session_id: "s1", cwd: dir }, { KJ_POLICY_ROLE: "coder" });
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status).toBe(0);
    expect(out).not.toMatch(/sin tocar un solo test|escribe o actualiza el test|write (?:a |or update )?tests?/i);
    expect(out).not.toMatch(/kj test\b.*--retry|ningun test|los tests son del tester/i);
  });

  it("when kj code's coder updates an existing source file without touching tests under a tester contract, ends cleanly without requesting a test", () => {
    recordContract();
    const sumFile = path.join(dir, "src", "sum.js");
    fs.writeFileSync(sumFile, "export function sum(a, b) {\n  return Number(a) + Number(b);\n}\n");
    runHook(dir, "posttooluse", { session_id: "s1", cwd: dir, tool_name: "Edit", tool_input: { file_path: sumFile } }, { KJ_POLICY_ROLE: "coder" });
    const res = runHook(dir, "stop", { session_id: "s1", cwd: dir }, { KJ_POLICY_ROLE: "coder" });
    const out = `${res.stdout}${res.stderr}`;
    expect(res.status).toBe(0);
    expect(out).not.toMatch(/sin tocar un solo test|escribe o actualiza el test|write (?:a |or update )?tests?/i);
    expect(out).not.toMatch(/kj test\b.*--retry|ningun test|los tests son del tester/i);
  });

  it("a host session still blocks when adding source without tests even with a tester contract", () => {
    recordContract();
    const extraFile = path.join(dir, "src", "extra.js");
    fs.writeFileSync(extraFile, "export function formatGap() {\n  return \"MARKER_HOST_CONTRACT_HU5949\";\n}\n");
    runHook(dir, "posttooluse", { session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: extraFile } });
    const res = runHook(dir, "stop", { session_id: "s1", cwd: dir });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/sin tocar un solo test/);
  });

  it("a coder session without a tester contract still blocks when adding source without tests", () => {
    const extraFile = path.join(dir, "src", "extra.js");
    fs.writeFileSync(extraFile, "export function formatGap() {\n  return \"MARKER_CODER_NO_CONTRACT_HU5949\";\n}\n");
    runHook(dir, "posttooluse", { session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: extraFile } }, { KJ_POLICY_ROLE: "coder" });
    const res = runHook(dir, "stop", { session_id: "s1", cwd: dir }, { KJ_POLICY_ROLE: "coder" });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/sin tocar un solo test/);
  });

  it("without a tester contract, adding source without tests still blocks the turn as before", () => {
    const extraFile = path.join(dir, "src", "extra.js");
    fs.writeFileSync(extraFile, "export function formatGap() {\n  return \"MARKER_NO_CONTRACT_HU5949\";\n}\n");
    runHook(dir, "posttooluse", { session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: extraFile } });
    const res = runHook(dir, "stop", { session_id: "s1", cwd: dir });
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/sin tocar un solo test/);
  });
});
