/**
 * MCP smoke for verify-pack (KJC-TSK-0844) — the karajan-mcp server of the
 * INSTALLED tarball is started over stdio with the SDK client and exercised
 * with kj_config and kj_code, no LLM involved; kj_run, retired in 5.0
 * (KJC-TSK-1318), must answer with its retirement notice. The MCP surface
 * was only proved by tests with every seam mocked and dogfooded by no
 * development session; KJC-BUG-0175 (taskFile promised, never read) and
 * KJC-BUG-0176 (kjHome declared, ignored) both shipped through that gap.
 *
 * What counts as a failure: the server not answering, a tool missing from
 * the list, or a handler that never reached its gate — "Missing required
 * field", "Config file not found", "taskFile read failed", "Unknown tool".
 * A rejection the gate itself hands back (no reviewer CLI on this machine,
 * Sonar, base branch) is the expected answer of an agentless runner and is
 * said explicitly, never hidden.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const FATAL = [/Missing required field/i, /Config file not found/i, /taskFile read failed/i, /Unknown tool/i];
const TOOLS = ["kj_config", "kj_code"];

/** The text of a tool answer, and whether it is a failure of the contract (not of the environment). */
export function classifyAnswer(tool, text) {
  const fatal = FATAL.find((re) => re.test(text));
  if (fatal) return { tool, ok: false, reason: `${tool} answered "${text.match(fatal)[0]}": the handler never reached its gate` };
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON: plain text answer */ }
  if (parsed && parsed.ok === false) return { tool, ok: true, gated: true, reason: String(parsed.error || "").slice(0, 200) };
  return { tool, ok: true, gated: false };
}

/**
 * @param {object} o
 * @param {string} o.serverPath - src/mcp/server.js of the install under test
 * @param {string} o.kjHome - a home holding kj.config.yml (passed as the tool's `kjHome` AND as KARAJAN_HOME)
 * @param {string} o.projectDir - an initialised git repo with a task file
 * @param {string} o.taskFile - path of the task (.md) relative to projectDir
 * @returns {Promise<{ok: boolean, findings: string[], answers: object[]}>}
 */
export async function mcpSmoke({ serverPath, kjHome, projectDir, taskFile, env = process.env, timeoutMs = 120_000 }) {
  const findings = [];
  const answers = [];
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverPath], cwd: projectDir, stderr: "pipe",
    env: { ...env, KARAJAN_HOME: kjHome },
  });
  const client = new Client({ name: "kj-verify-pack", version: "0" });
  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs })
      .catch((err) => { throw new Error(`${name} timed out or failed: ${err.message}`, { cause: err }); });
    const text = (res.content || []).map((c) => c.text || "").join("\n");
    const verdict = classifyAnswer(name, text);
    answers.push(verdict);
    if (!verdict.ok) findings.push(verdict.reason);
    return verdict;
  };
  // A hang fails within timeoutMs and names the step that hung (HU-5640).
  const step = async (label, run) => {
    try { return await run(); } catch (err) { throw new Error(`${label} timed out or failed: ${err.message}`, { cause: err }); }
  };
  try {
    await step("connect/initialize", () => client.connect(transport, { timeout: timeoutMs }));
    const listed = new Set((await step("listTools (tools/list)", () => client.listTools(undefined, { timeout: timeoutMs }))).tools.map((t) => t.name));
    for (const t of TOOLS) if (!listed.has(t)) findings.push(`${t} is not listed by the server`);
    if (findings.length > 0) return { ok: false, findings, answers };
    const config = await call("kj_config", { kjHome, json: true });
    if (config.gated) findings.push(`kj_config refused: ${config.reason}`);
    // The task travels ONLY as a file: the handler must read it before any
    // gate. The coder is a name no machine has, so the gate stops the call
    // before a single LLM token, on a laptop with real agents as much as in CI.
    const code = await call("kj_code", { kjHome, projectDir, taskFile, coder: "kj-verify-stub" });
    // Its gate: the bootstrap on a runner with no agent CLI (CI), the unknown coder anywhere else.
    // Both come after the taskFile is read; an answer that is not a refusal ran something.
    if (!code.gated || !/Unsupported agent: kj-verify-stub|BOOTSTRAP FAILED/.test(code.reason)) findings.push(`kj_code did not stop at its gate with the stub coder: ${code.reason ?? "it answered ok"}`);
    // KJC-TSK-1318: a retired tool says so and points at the migration guide.
    const retired = await call("kj_run", { kjHome, projectDir, task: "x" });
    if (!/^kj run was retired in 5\.0/.test(retired.reason ?? "")) findings.push(`kj_run did not answer with its retirement notice: ${retired.reason}`);
  } catch (err) {
    findings.push(`MCP session failed: ${err.message}`);
  } finally {
    await client.close().catch(() => {});
  }
  return { ok: findings.length === 0, findings, answers };
}
