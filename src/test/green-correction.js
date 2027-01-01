// HU-6423: a retry whose tests pass proves no red. It is still accepted when it corrects the card's own contract tests, as a
// note or a review thread asks, over code already committed, and an AI other than the tester confirms the correction.
import { callLimits } from "../agents/call-limits.js";
import { modelUsed } from "../agents/dead-models.js";
import { orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { resolveRole } from "../config/role-resolver.js";
import { repeatedAi } from "../config/same-ai.js";
import { dataBlock, section } from "../hu/role-answer.js";
import { agentAnswerText, parseMaybeJsonString } from "../review/parser.js";
import { autoFallbackOn } from "../review/reviewer-backups.js";
import { changedFrom, stateOf, textOnDisk } from "./refused-run.js";

const INSTRUCTIONS = `You check a correction of a card's tests. Another AI, the tester, wrote those tests and has now corrected them, as the note below asks. The card's code is committed and the corrected tests pass on it, so no failing run proves them: your answer is the only check. Read the repository if you need to. Change no file.

Confirm the correction only when all of this is true:
- The change is the one the note asks for, and nothing else.
- It weakens no assertion the card's acceptance criteria need.
- Every requirement of the card still has a test in the card's test files.

Answer only with one JSON object: {"approved": true or false, "reason": "<why, naming the assertion or the requirement when you reject it>"}`;

/** The files the round corrects, or null when it is no correction kj may ask about: each one has to be new in the branch, and in the contract or one replacement per contract file dropped. */
export function correctedFiles({ byTester, drop, contract, newInBranch }) {
  const inContract = new Set(contract.files.map((f) => f.path));
  const corrected = byTester.filter((p) => !drop.includes(p));
  const added = corrected.filter((p) => !inContract.has(p));
  const replaces = added.length <= drop.length && drop.every((p) => inContract.has(p)); // a file the contract never held leaves no place for another
  return corrected.length > 0 && replaces && [...corrected, ...drop].every(newInBranch) ? corrected : null;
}

const fileBlock = (path, when, text) => dataBlock(`${path}, ${when}`, "test-file", text, "a test file's content");

/** The confirmer's prompt: the card, the note, each changed file before and after, and the tests the contract holds now. */
function confirmPrompt({ card, note, corrected, drop, paths, before, after }) {
  const criteria = card.acceptanceTests.map((t) => t.content.trim()).join("\n\n");
  return [
    INSTRUCTIONS,
    dataBlock(`Card ${card.huId}`, "card", `${card.title ?? ""}\n\n${criteria}`.trim()),
    dataBlock("What the correction was asked to do", "note", note, "the note, or the review threads, the tester was given"),
    ...[...drop, ...corrected].filter((p) => before(p) !== null).map((p) => fileBlock(p, "before the correction", before(p))),
    ...corrected.map((p) => fileBlock(p, "after the correction", after(p))),
    section("Files that left the card's tests", drop.map((p) => `- ${p}`).join("\n")),
    section("The card's test files now", paths.map((p) => `- ${p}`).join("\n")),
  ].filter(Boolean).join("\n\n");
}

/** The answer as { approved, reason }, or null when kj cannot read it. */
function readConfirmation(output) {
  const answer = parseMaybeJsonString(agentAnswerText(output));
  const reason = typeof answer?.reason === "string" ? answer.reason.trim() : "";
  return typeof answer?.approved === "boolean" && reason ? { approved: answer.approved, reason } : null;
}

/** Whether an agent, on the model it runs, is the tester's AI. */
const isTesterAi = (tester, { provider, model }) => repeatedAi(provider, model, [{ ...tester, as: "tester", ran: true }]) !== null;

/** Who may confirm: the reviewer, its backups and Solomon, in that order, each once and never the tester's AI. */
function confirmers(config, tester) {
  const backups = autoFallbackOn(config) ? orderedChain(config?.roles?.reviewer?.fallback, () => null).ordered.map(({ link }) => link) : [];
  const links = [resolveRole(config, "reviewer"), ...backups, resolveRole(config, "solomon")].filter((link) => link?.provider && !isTesterAi(tester, link));
  return [...new Map(links.map(({ provider, model = null }) => [`${provider}::${model ?? ""}`, { provider, model }])).values()];
}

async function askOne({ provider, model }, { prompt, config, logger, deps }) {
  try {
    await deps.assertAgentsAvailable([provider]);
    const agent = deps.createAgent(provider, withRoleModel(config, "reviewer", provider, model), logger);
    return await agent.runTask({ prompt, role: "reviewer", ...callLimits(config) });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Who answered and the model it ran, as the agent reports them: the model kj passed on counts only when it reports none, and only for the provider kj asked. */
export function answeredBy(answer, asked) {
  const provider = answer.provider ?? asked.provider;
  const passedOn = provider === asked.provider ? modelUsed(provider, asked.model) : null;
  return { provider, model: answer.substituteModel ?? answer.model ?? passedOn };
}

/** Asks each confirmer in turn until an AI other than the tester answers: { answer, by }, or { error } when none does. */
async function askConfirmers({ tester, config, logger, ...ask }) {
  const failed = [];
  for (const link of confirmers(config, tester)) {
    logger.info(`The corrected tests pass, so no red proves them: asking ${link.provider} to confirm the correction.`);
    const answer = await askOne(link, { ...ask, config, logger });
    const by = answer?.ok ? answeredBy(answer, link) : null;
    if (by && !isTesterAi(tester, by)) return { answer, by };
    const cause = by ? `${by.provider} answered, which is the tester's AI` : String(answer?.error ?? "no answer").split("\n")[0].slice(0, 200);
    failed.push(`${link.provider}: ${cause}`);
    if (answer?.leftRunning) break; // what it started may still change files: nobody else is asked
  }
  const why = failed.length ? ` (${failed.join("; ")})` : "";
  return { error: `no AI other than the tester is available to confirm the correction${why}, nothing recorded` };
}

/** { correction } when another AI confirms the round, else { error } saying why it does not count. */
export async function confirmCorrection({ projectDir, base, tester, config, logger, deps, ...round }) {
  const texts = new Map(round.corrected.map((p) => [p, textOnDisk(projectDir, p)]));
  const unshown = round.corrected.filter((p) => texts.get(p) === null);
  if (unshown.length) return { error: `kj shows another AI only regular files inside the project, never a link or a file behind one, nothing recorded: ${unshown.join(", ")}` };
  const prompt = confirmPrompt({ ...round, after: (p) => texts.get(p) });
  const found = stateOf(projectDir, base);
  const { answer, by, error } = await askConfirmers({ tester, prompt, config, logger, deps });
  const changed = changedFrom(projectDir, base, found);
  if (changed.length) return { error: `the AI asked to confirm the correction changed the tree, nothing recorded: ${changed.join(", ")}` };
  if (error) return { error };
  const said = readConfirmation(answer.output);
  if (!said) return { error: `kj cannot read ${by.provider}'s answer, so nothing confirms the correction, nothing recorded` };
  if (!said.approved) return { error: `${by.provider} does not confirm the correction, nothing recorded: ${said.reason}` };
  const why = "a correction of the card's tests over its committed code: they pass, so kj saw no red";
  return { correction: { why, confirmedBy: by, reason: said.reason, ...(round.drop.length && { dropped: round.drop }) } };
}
