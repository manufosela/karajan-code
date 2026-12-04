// HU-5329: kj test --card: the tester (by default Solomon's agent, never the coder) writes the card's failing tests, kj records only those.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { createAgent } from "../agents/index.js";
import { assertAgentsAvailable } from "../agents/availability.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { ragQueryText, resolveRagContext } from "../prompts/session-context.js";
import { buildTesterPrompt } from "../prompts/tester.js";
import { resolveRole, resolveTester } from "../config/role-resolver.js";
import { withRoleModel } from "../brain/role-fallback-chain.js";
import { createCliProgressReporter } from "../utils/cli-progress.js";
import { headCommit, treeChanges, treeIsClean } from "../usage/tree-lines.js";

const DEFAULT_DEPS = { resolveCardContext, assertAgentsAvailable, createAgent, resolveRagContext };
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
  let recorded = null; // the tester runs outside the sandbox (kj test *): from here on only a contract kj writes survives
  try {
    const base = headCommit(projectDir); // the tree is clean: every change from here on is the tester's, even one it commits
    const result = await runTester({ config, flags, card, tester, logger, deps: d });
    if (!result.ok) return refuse(logger, result.error || `the tester failed (exit ${result.exitCode})`);
    const ranBy = result.provider ?? tester.provider;
    if (ranBy === resolveRole(config, "coder").provider) return refuse(logger, `the coder's agent (${ranBy}) wrote the tests, nothing recorded`);
    const changes = treeChanges(projectDir, base);
    const notTests = changes.filter((c) => !isTestFile(c.path)).map((c) => c.path);
    if (notTests.length) return refuse(logger, `the tester touched non-test files, nothing recorded: ${notTests.join(", ")}`);
    const deleted = changes.filter((c) => c.status === "D").map((c) => c.path);
    if (deleted.length) return refuse(logger, `the tester deleted test files, nothing recorded: ${deleted.join(", ")}`);
    if (!changes.length) return refuse(logger, "the tester wrote no test, nothing recorded");
    const files = changes.map(({ path }) => ({ path, sha256: sha256Of(join(projectDir, path)) }));
    recorded = record({ projectDir, logger, manifest: { card: card.huId, tester, ranBy, files, red: "unverified", at: new Date().toISOString() } });
    return recorded;
  } finally { if (!recorded) fs.rmSync(contractFile(projectDir, card.huId), { force: true }); }
}

async function runTester({ config, flags, card, tester, logger, deps }) { // one attempt, no fallback chain: a fallback could hand the tests to the coder's agent
  const prompt = buildTesterPrompt({ card, rag: (await deps.resolveRagContext({ task: ragQueryText({ task: card.title, card }), config, logger }))?.section ?? null });
  const agent = deps.createAgent(tester.provider, withRoleModel(config, "tester", tester.provider, tester.model), logger);
  const progress = createCliProgressReporter({ role: "tester", quiet: Boolean(flags.brief) });
  const result = await agent.runTask({ prompt, onOutput: progress.onOutput, role: "tester" }).catch((err) => { progress.finish("failed"); throw err; });
  progress.finish(result.ok ? "done" : "failed");
  return result;
}

function record({ projectDir, logger, manifest }) {
  const file = contractFile(projectDir, manifest.card);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  logger.info(`Tests written by ${manifest.ranBy} (${manifest.tester.source}): ${manifest.files.length} file(s), not yet checked that they fail: run them before kj code --card ${manifest.card} (the coder may not change them).`);
  return { ok: true, ...manifest };
}

const contractFile = (projectDir, cardId) => join(projectDir, ".karajan", "harness", "test-contract", `${cardId}.json`);
const sha256Of = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const refuse = (logger, error) => { logger.error(error); process.exitCode = 1; return { ok: false, error }; };
