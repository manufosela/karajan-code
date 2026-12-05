// HU-5329: kj test --card: the tester (by default Solomon's agent, never the coder) writes the card's failing tests, kj records only those.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { createAgent } from "../agents/index.js";
import { assertAgentsAvailable } from "../agents/availability.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { takeCard } from "../hu/take-card.js";
import { ragQueryText, resolveRagContext } from "../prompts/session-context.js";
import { buildTesterPrompt } from "../prompts/tester.js";
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { withRoleModel } from "../brain/role-fallback-chain.js";
import { createCliProgressReporter } from "../utils/cli-progress.js";
import { headCommit, treeChanges, treeIsClean } from "../usage/tree-lines.js";
import { pinnedCommands } from "../harden/pinned-commands.js";
import { chooseRunner, classify, lastLines } from "../test/red-check.js";

const runTestFiles = ({ command, args, cwd }) => { // argv, no shell: a file name is never interpolated
  const r = spawnSync(command, args, { cwd, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 5 * 60 * 1000, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const spawnError = r.error ? `\n${r.error.message}` : "";
  return { exitCode: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}${spawnError}` };
};
const DEFAULT_DEPS = { resolveCardContext, assertAgentsAvailable, createAgent, resolveRagContext, pinnedCommands, runTestFiles, takeCard };
const isTestName = (name) => [".test.", ".spec.", "_test.", "_spec."].some((part) => name.includes(part)) || (name.startsWith("test_") && name.endsWith(".py"));
const isTestFile = (path) => path.split("/").slice(0, -1).some((dir) => ["test", "tests", "__tests__", "spec"].includes(dir)) || isTestName(path.split("/").at(-1));

export async function testAuthorCommand({ config, logger, flags = {}, deps = {} }) {
  const d = { ...DEFAULT_DEPS, ...deps };
  const projectDir = config?.projectDir || process.cwd();
  const card = await d.resolveCardContext({ projectDir, ref: flags.card || null });
  if (!/^[\w-]+$/.test(card?.huId ?? "")) return refuse(logger, `not a card id kj can name a file after: ${card?.huId}`);
  if (!treeIsClean(projectDir)) return refuse(logger, "kj test needs a clean tree: commit or set aside your changes first");
  if (!card.acceptanceTests?.length) return refuse(logger, "the card has no acceptance criteria: write them first");
  const tester = resolveTester(config);
  if (tester.refused) return refuse(logger, `${tester.refused}: set roles.tester.provider (and model) to an agent other than the coder`);
  await d.assertAgentsAvailable([tester.provider]);
  // KJC-TSK-1880 (ADR 0073): the card is in progress before the tester works it.
  await d.takeCard({ config: { ...config, projectDir }, card, logger });
  let recorded = null; // the tester runs outside the sandbox (kj test *): from here on only a contract kj writes survives
  try {
    const base = headCommit(projectDir); // the tree is clean: every change from here on is the tester's, even one it commits
    const result = await runTester({ config, flags, card, tester, logger, deps: d });
    if (!result.ok) return refuse(logger, result.error || `the tester failed (exit ${result.exitCode})`);
    const ranBy = result.provider ?? tester.provider;
    if (ranBy === resolveRole(config, "coder").provider) return refuse(logger, `the coder's agent (${ranBy}) wrote the tests, nothing recorded`);
    const written = testerChanges(projectDir, base);
    const ran = written.error ? written : await redAndUnchanged({ projectDir, base, paths: written.paths, logger, deps: d });
    if (ran.error) return refuse(logger, ran.error);
    recorded = record({ projectDir, logger, manifest: { card: card.huId, tester, ranBy, files: ran.files, red: ran.red, at: new Date().toISOString() } });
    return recorded;
  } finally { if (!recorded) fs.rmSync(contractFile(projectDir, card.huId), { force: true }); }
}
function testerChanges(projectDir, base) {
  const changes = treeChanges(projectDir, base);
  const notTests = changes.filter((c) => !isTestFile(c.path)).map((c) => c.path);
  if (notTests.length) return { error: `the tester touched non-test files, nothing recorded: ${notTests.join(", ")}` };
  const deleted = changes.filter((c) => c.status === "D").map((c) => c.path);
  if (deleted.length) return { error: `the tester deleted test files, nothing recorded: ${deleted.join(", ")}` };
  return changes.length ? { paths: changes.map((c) => c.path) } : { error: "the tester wrote no test, nothing recorded" };
}

async function runTester({ config, flags, card, tester, logger, deps }) { // one attempt, no fallback chain: a fallback could hand the tests to the coder's agent
  const prompt = buildTesterPrompt({ card, rag: (await deps.resolveRagContext({ task: ragQueryText({ task: card.title, card }), config, logger }))?.section ?? null });
  const agent = deps.createAgent(tester.provider, withRoleModel(config, "tester", tester.provider, tester.model), logger);
  const progress = createCliProgressReporter({ role: "tester", quiet: Boolean(flags.brief) });
  const result = await agent.runTask({ prompt, onOutput: progress.onOutput, role: "tester" }).catch((err) => { progress.finish("failed"); throw err; });
  progress.finish(result.ok ? "done" : "failed");
  return result;
}

// HU-5332: the red verdict is about the tree as the tester left it: a run that changes any path or hash records nothing.
async function redAndUnchanged({ projectDir, base, paths, logger, deps }) {
  const before = fingerprint(projectDir, base);
  const red = await checkRed({ projectDir, paths, logger, deps });
  if (red.error) return red;
  const after = fingerprint(projectDir, base);
  const changed = [...new Set(before.keys()).union(after)].filter((path) => before.get(path) !== after.get(path)).toSorted();
  if (changed.length) return { error: `the tests changed files while running: ${changed.join(", ")}` };
  return { red: red.status, files: paths.map((path) => ({ path, sha256: before.get(path) })) };
}
const fingerprint = (dir, base) => new Map(treeChanges(dir, base).map((c) => [c.path, c.status === "D" ? "D" : sha256Of(join(dir, c.path))]));
// HU-5332: the new tests must fail before the code exists; tests that already pass pin nothing new.
async function checkRed({ projectDir, paths, logger, deps }) {
  if ((await deps.pinnedCommands(projectDir)).test) return unverified(logger, "the pinned test command's output cannot be read reliably");
  const dir = fs.mkdtempSync(join(os.tmpdir(), "kj-red-check-"));
  try {
    const reportFile = join(dir, "report");
    const runner = chooseRunner({ pkg: readJson(join(projectDir, "package.json")), python: readPython(projectDir), reportFile }, paths);
    if (!runner) return unverified(logger, "no test runner kj can read (vitest, jest or pytest) in this project");
    if (!runner.command) return unverified(logger, `red is verified for vitest projects; ${runner.name} comes in HU-5340`);
    const { exitCode, output } = deps.runTestFiles({ command: runner.command, args: runner.args, cwd: projectDir });
    const { verdict, reason } = classify({ exitCode, report: readReport(reportFile), files: paths, root: projectDir });
    if (verdict === "red") return { status: "verified" };
    if (verdict === "unverified") return unverified(logger, reason);
    logger.error(lastLines(output));
    return { error: verdict === "green" ? `the tester's tests already pass, they encode nothing new: ${reason}` : `the tester's tests do not run: ${reason}` };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const unverified = (logger, why) => { logger.warn(`The tests stay unverified: ${why}.`); return { status: "unverified" }; };
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const readJson = (file) => { const text = readText(file); return text ? JSON.parse(text) : null; };
const readReport = (file) => { try { return readJson(file); } catch { return null; } }; // a truncated JSON reads as none
const readPython = (dir) => ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "setup.cfg"].map((f) => readText(join(dir, f))).join("\n");

function record({ projectDir, logger, manifest }) {
  const file = contractFile(projectDir, manifest.card);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const state = manifest.red === "verified" ? "checked that they fail" : "not yet checked that they fail: run them";
  logger.info(`Tests written by ${manifest.ranBy} (${manifest.tester.source}): ${manifest.files.length} file(s), ${state} before kj code --card ${manifest.card} (the coder may not change them).`);
  return { ok: true, ...manifest };
}

const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
const sha256Of = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const refuse = (logger, error) => { logger.error(error); process.exitCode = 1; return { ok: false, error }; };
