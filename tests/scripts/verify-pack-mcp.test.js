// KJC-TSK-0844 — the MCP smoke of verify-pack, run here against the source
// tree: a fresh no-remote repo initialised by `kj init`, an isolated home,
// and the real server over stdio. No LLM: kj_review is expected to stop at
// its gate (no reviewer CLI, base branch…), never at "Missing required field".
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { classifyAnswer, mcpSmoke } from "../../scripts/verify-pack-mcp.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SERVER = path.join(ROOT, "src", "mcp", "server.js");
const KJ = path.join(ROOT, "bin", "kj.js");

describe("classifyAnswer", () => {
  it("a handler that never reached its gate is a failure; a gate refusal is an explicit pass", () => {
    expect(classifyAnswer("kj_review", JSON.stringify({ ok: false, error: "Missing required field: task (or pass taskFile with a .md path)" })).ok).toBe(false);
    expect(classifyAnswer("kj_review", "BOOTSTRAP FAILED\n  FAIL  config: Config file not found").ok).toBe(false);
    expect(classifyAnswer("kj_review", JSON.stringify({ ok: false, error: "taskFile read failed: ENOENT" })).ok).toBe(false);
    expect(classifyAnswer("kj_review", JSON.stringify({ ok: false, error: "Coder agent \"claude\" not found" }))).toMatchObject({ ok: true, gated: true });
    expect(classifyAnswer("kj_status", JSON.stringify({ lines: [] }))).toMatchObject({ ok: true, gated: false });
  });
});

describe("mcpSmoke against the source tree", () => {
  let tmp; let home; let env;
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-mcp-smoke-"));
    home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(repo, { recursive: true });
    const { CLAUDECODE: _omit, ...clean } = process.env;
    env = { ...clean, HOME: home, USERPROFILE: home, KARAJAN_HOME: path.join(home, ".karajan"), CI: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const init = spawnSync(process.execPath, [KJ, "init", "--no-interactive", "--no-ollama", "--no-rtk", "--no-squeezr", "--no-qmd", "--no-sonar", "--no-harden"], { cwd: repo, env, encoding: "utf8", timeout: 180_000 });
    if (init.status !== 0) throw new Error(`kj init failed: ${(init.stderr || init.stdout || "").slice(-600)}`);
    execFileSync("git", ["checkout", "-q", "-b", "smoke/mcp"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "task.md"), "Add a greeting helper\n");
    fs.writeFileSync(path.join(repo, "hello.js"), "export const hi = () => 'hi';\n");
    execFileSync("git", ["add", "hello.js"], { cwd: repo });
  }, 240_000);
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it("the server lists the tools, answers kj_config, kj_code reads the taskFile before its gate, and kj_run says it is retired", async () => {
    const res = await mcpSmoke({ serverPath: SERVER, kjHome: env.KARAJAN_HOME, projectDir: path.join(tmp, "repo"), taskFile: "task.md", env });
    expect(res.findings, res.findings.join("\n")).toEqual([]);
    expect(res.ok).toBe(true);
    const code = res.answers.find((a) => a.tool === "kj_code");
    expect(code).toBeTruthy();
    // Said, not hidden: this runner has no such coder, so the gate answers — and that is the pass.
    if (code.gated) {
      console.info(`kj_code reached its gate: ${code.reason}`);
      expect(code.reason).not.toMatch(/Missing required field|Config file not found/);
    }
    expect(res.answers.find((a) => a.tool === "kj_run")?.reason).toMatch(/kj run was retired in 5\.0/);
  }, 180_000);
});

const STUB_MCP_SERVER = `
import readline from "node:readline";

const hangStep = process.env.STUB_HANG_STEP || "";
const bootDelayMs = Number(process.env.STUB_BOOT_DELAY_MS || 0);
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");

// Safety cap so a timed-out test never leaks a child process.
setTimeout(() => process.exit(0), 25_000).unref();

const payloads = {
  kj_config: JSON.stringify({ ok: true }),
  kj_code: JSON.stringify({ ok: false, error: "Unsupported agent: kj-verify-stub" }),
  kj_run: JSON.stringify({ ok: false, error: "kj run was retired in 5.0 — see MIGRATION-v5.md" }),
};

function start() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const req = JSON.parse(line);
    if (req.id === undefined) return;
    const step = req.method === "tools/call" ? req.params?.name : req.method;
    if (step === hangStep) return;
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: req.params?.protocolVersion || "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "stub-mcp", version: "0.0.1" },
        },
      });
    } else if (req.method === "ping") {
      send({ jsonrpc: "2.0", id: req.id, result: {} });
    } else if (req.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: [
            { name: "kj_config", inputSchema: { type: "object" } },
            { name: "kj_code", inputSchema: { type: "object" } },
          ],
        },
      });
    } else if (req.method === "tools/call") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: { content: [{ type: "text", text: payloads[req.params?.name] || "{}" }] },
      });
    }
  });
}

if (bootDelayMs > 0) setTimeout(start, bootDelayMs);
else start();
`;

// HU-5640: mcpSmoke must honor its timeout budget across startup (connect/initialize),
// listTools, and tool calls — and on a real hang, fail promptly naming the step that hung.
describe("mcpSmoke startup, request budget and hang diagnostics (HU-5640)", () => {
  let tmp;
  let stubServer;
  let kjHome;
  let projectDir;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kj-mcp-budget-"));
    stubServer = path.join(tmp, "stub-mcp-server.mjs");
    kjHome = path.join(tmp, "home", ".karajan");
    projectDir = path.join(tmp, "repo");
    fs.mkdirSync(kjHome, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "task.md"), "Stub task\n");
    fs.writeFileSync(stubServer, STUB_MCP_SERVER);
  });

  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it("succeeds when a slow-booting MCP server becomes ready within the budget", async () => {
    const res = await mcpSmoke({
      serverPath: stubServer,
      kjHome,
      projectDir,
      taskFile: "task.md",
      env: { ...process.env, STUB_BOOT_DELAY_MS: "500" },
      timeoutMs: 10_000,
    });
    expect(res.findings, res.findings.join("\n")).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.answers.map((a) => a.tool)).toEqual(["kj_config", "kj_code", "kj_run"]);
  }, 20_000);

  it("bounds connect/initialize with timeoutMs and reports the hung step on a real startup hang", async () => {
    const startedAt = Date.now();
    const res = await mcpSmoke({
      serverPath: stubServer,
      kjHome,
      projectDir,
      taskFile: "task.md",
      env: { ...process.env, STUB_HANG_STEP: "initialize" },
      timeoutMs: 1_500,
    });
    const elapsed = Date.now() - startedAt;
    const summary = res.findings.join("\n");
    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(10_000);
    expect(summary).toMatch(/connect|init|start|ready|handshake/i);
    expect(summary).toMatch(/timed? ?out|-32001/i);
  }, 15_000);

  it("bounds listTools with timeoutMs and reports the hung step when tools/list hangs", async () => {
    const startedAt = Date.now();
    const res = await mcpSmoke({
      serverPath: stubServer,
      kjHome,
      projectDir,
      taskFile: "task.md",
      env: { ...process.env, STUB_HANG_STEP: "tools/list" },
      timeoutMs: 1_500,
    });
    const elapsed = Date.now() - startedAt;
    const summary = res.findings.join("\n");
    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(10_000);
    expect(summary).toMatch(/listTools|tools\/list|list[_ -]?tools/i);
    expect(summary).toMatch(/timed? ?out|-32001/i);
  }, 15_000);

  it.each(["kj_config", "kj_code", "kj_run"])("reports %s when that tool call hangs", async (tool) => {
    const startedAt = Date.now();
    const res = await mcpSmoke({
      serverPath: stubServer,
      kjHome,
      projectDir,
      taskFile: "task.md",
      env: { ...process.env, STUB_HANG_STEP: tool },
      timeoutMs: 1_500,
    });
    const elapsed = Date.now() - startedAt;
    const summary = res.findings.join("\n");
    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(10_000);
    expect(summary).toContain(tool);
    expect(summary).toMatch(/timed? ?out|-32001/i);
  }, 15_000);
});
