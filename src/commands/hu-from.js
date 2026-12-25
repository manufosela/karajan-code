// HU-5935 (ADR 0090): kj hu add --from <file>. The card-writer role writes the cards from the person's request, with the
// project's RAG, ADRs, rules and board; kj creates them through kj hu add's own path (huCommand hands it addCard).
import fs from "node:fs";
import { join, relative } from "node:path";
import { createAgent } from "../agents/index.js";
import { resolveRole } from "../config/role-resolver.js";
import { orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { outOfQuota, quotaAnswerOf } from "../review/reviewer-backups.js";
import { resolveRagContext } from "../prompts/session-context.js";
import { loadRoleInstructions } from "../prompts/prompt-resolver.js";
import { collectAcceptedAdrs } from "../audit/adr-context.js";
import { listPlans, loadPlan } from "../plan/plan-store.js";
import { gitListedFiles } from "../test/contract.js";
import { entryOf } from "../hu/card-cycle.js";
import { createLogger } from "../utils/logger.js";
import { CARD_WRITER_ROLE, criterionText, writeCards } from "../hu/card-writer.js";

const ROLE_OWNED = { ac: "--ac", criteria: "--criteria", tier: "--tier", tierReason: "--tier-reason", taskType: "--task-type", id: "--id", tests: "--tests", scope: "--scope" };
const given = (value) => (Array.isArray(value) ? value.length > 0 : value != null && value !== "");
const without = (what) => console.warn(`⚠ the card-writer works without ${what}`);

function assertFromInputs(args, flags) {
  const owned = [...(given(args[0]) ? ["the title"] : []), ...Object.entries(ROLE_OWNED).filter(([key]) => given(flags[key])).map(([, flag]) => flag)];
  if (owned.length) throw new Error(`kj hu add --from: the card-writer role decides the title, criteria, tier and task type, and may write several cards, so ids, tests and scope are not taken; drop ${owned.join(", ")}`);
}

function readRequest(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) { throw new Error(`kj hu add --from: cannot read ${file} (${err.code ?? err.message})`, { cause: err }); }
  if (!text.trim()) throw new Error(`kj hu add --from: ${file} is empty: write the person's request in it`);
  return text;
}

// Each part of the context is best effort: a missing one is said, and the role works without it.
async function bestEffort(what, read, empty) {
  try { return (await read()) || empty; } catch (err) { without(`${what} (${err.message})`); return empty; }
}
const sectionOf = (rag) => (typeof rag === "string" ? rag : rag?.section ?? "");
function adrText(adrs) {
  if (typeof adrs === "string") return adrs;
  if (!adrs?.available) throw new Error(adrs?.reason ?? "no answer");
  return adrs.adrs.map(({ number, title, decision }) => `- ADR ${number} ${title}: ${decision}`).join("\n");
}
function rulesOf(projectDir) {
  const files = ["AGENTS.md", "CONTRIBUTING.md"].filter((file) => fs.existsSync(join(projectDir, file)));
  if (!files.includes("AGENTS.md")) without("the repo's AGENTS.md");
  return files.map((file) => `### ${file}\n${fs.readFileSync(join(projectDir, file), "utf8")}`).join("\n\n");
}
async function boardRows(projectDir, shared, deps) {
  if (shared) return deps.manager.list();
  const plans = await Promise.all((await listPlans(projectDir)).map((meta) => loadPlan(projectDir, meta.planId)));
  return plans.flatMap((plan) => plan.hus || []);
}

async function contextOf({ request, config, projectDir, shared, deps }) {
  const logger = { warn: (line) => console.warn(`⚠ ${line}`), info: () => {} };
  const rag = sectionOf(await bestEffort("the RAG", () => (deps.resolveRagContext ?? resolveRagContext)({ task: request, config, logger }), ""));
  const adrs = await bestEffort("the ADRs", async () => adrText(await (deps.collectAcceptedAdrs ?? collectAcceptedAdrs)(projectDir)), "");
  const rules = await bestEffort("the repo's rules", () => rulesOf(projectDir), "");
  const rows = await bestEffort("the board's cards", () => boardRows(projectDir, shared, deps), []);
  const cards = rows.filter((hu) => hu.status !== "skipped").map((hu) => ({ id: hu.short_id || hu.id, status: hu.status, title: hu.title }));
  return { rag, adrs, rules, cards };
}

/** The role on the panel's coder (or roles.card-writer), read only; out of quota, its backups in the same command. */
function cardWriterRunner(config) {
  const first = resolveRole(config, CARD_WRITER_ROLE);
  if (!first.provider) throw new Error("no agent resolves for the card-writer: declare roles.card-writer or the panel's coder");
  const chain = config?.roles?.[CARD_WRITER_ROLE]?.fallback ?? config?.roles?.coder?.fallback;
  const links = [first, ...orderedChain(chain, () => null).ordered.map(({ link }) => link)];
  const logger = createLogger();
  return async ({ prompt }) => {
    for (const [i, link] of links.entries()) {
      const agent = createAgent(link.provider, withRoleModel(config, CARD_WRITER_ROLE, link.provider, link.model), logger);
      const result = await agent.reviewTask({ prompt, role: CARD_WRITER_ROLE }).catch(quotaAnswerOf);
      if (result.ok) return { output: result.output, provider: link.provider, model: link.model ?? result.model ?? null };
      const next = links[i + 1];
      if (!next || !outOfQuota(result)) throw new Error(`the card-writer (${link.provider}) failed: ${result.error}`);
      console.warn(`⚠ the card-writer's agent ${link.provider} hit its quota or rate limit: switching to its backup ${next.provider}`);
    }
  };
}

// The tree as the role finds it and leaves it: every path git lists, or every file and symlink outside a repo.
const allFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => relative(dir, join(entry.parentPath, entry.name)));
// Each path as lstat finds it, never followed: a symlink by its target, a file by its executable bit and its bytes (a chmod,
// or an edit that keeps the size and the mtime, shows), anything else by its type.
function treeSnapshot(dir) {
  const files = fs.existsSync(join(dir, ".git")) ? gitListedFiles(dir) : allFiles(dir);
  return new Map(files.map((file) => [file, entryOf(join(dir, file))]));
}
const changedFiles = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)).toSorted();

const say = (flags, value, human) => { console.log(flags.json ? JSON.stringify(value) : human); return value; };
const cardFlags = (card, writtenBy, flags) => ({
  ac: card.criteria.map(criterionText), tier: card.tier, tierReason: card.tierReason, taskType: card.taskType,
  ref: flags.ref, json: flags.json, silent: flags.json, written: { story: card.story, estimate: card.estimate, writtenBy },
});

async function createAll(cards, writtenBy, flags, addCard) {
  if (given(flags.ref) && cards.length > 1) throw new Error(`--ref links one card, and the card-writer split the request into ${cards.length}: run it without --ref and link each replica with its own`);
  const created = [];
  for (const card of cards) {
    try { created.push(await addCard(card.title, cardFlags(card, writtenBy, flags))); } catch (err) {
      const made = created.map((hu) => hu.short_id || hu.id).join(", ") || "none";
      throw new Error(`"${card.title}" was not created (${err.message}). Created: ${made}. Not created: ${cards.slice(created.length).map((c) => `"${c.title}"`).join(", ")}`, { cause: err });
    }
  }
  if (flags.json) console.log(JSON.stringify({ cards: created, writtenBy }));
  return { cards: created, writtenBy };
}

function actOn(answer, flags, addCard) {
  const { questions, adopt, done, cards, writtenBy } = answer;
  if (questions) return say(flags, { questions }, `The card-writer needs answers before writing the card; nothing is created:\n${questions.map((q) => `  · ${q}`).join("\n")}`);
  if (adopt) return say(flags, { adopt, writtenBy }, `${adopt.id} already covers the request: ${adopt.why}. Nothing is created: work that card.`);
  if (done) return say(flags, { done, writtenBy }, `Already done in ${done.where}: ${done.why}. Nothing is created.`);
  return createAll(cards, writtenBy, flags, addCard);
}

/** kj hu add --from <file>: refused before any agent runs when an input the role decides is given, or the file has no request. */
export async function addFromRequest({ config, projectDir, shared, args, flags, deps, addCard }) {
  assertFromInputs(args, flags);
  const request = readRequest(flags.from);
  const context = await contextOf({ request, config, projectDir, shared, deps });
  const { instructions } = await loadRoleInstructions({ role: CARD_WRITER_ROLE, provider: resolveRole(config, CARD_WRITER_ROLE).provider, projectDir });
  const before = treeSnapshot(projectDir);
  const answer = await writeCards({ request, context, instructions: instructions?.trim() || undefined, runRole: deps.runRole ?? cardWriterRunner(config) });
  const changed = changedFiles(before, treeSnapshot(projectDir));
  if (changed.length) throw new Error(`the card-writer changed the tree while it ran, so nothing is created: ${changed.join(", ")}`);
  return actOn(answer, flags, addCard);
}
