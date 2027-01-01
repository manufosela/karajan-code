/**
 * One-shot cross-AI review (ENV-B1, KJC-TSK-0637) — the v4 primitive.
 *
 * The HOST agent (Claude Code, Codex) orchestrates the work; Karajan
 * routes the review to a DIFFERENT AI and records the verdict tied to
 * the exact diff (verdict-store). No cross-AI reviewer available is an
 * error, never a silent fallback to the host: without a second pair of
 * eyes there is no verdict, and without a verdict the pre-commit gate
 * (ENV-C) keeps the commit out.
 */
import { createAgent } from "../agents/index.js";
import { traceActivity } from "../agents/activity.js";
import { callLimits } from "../agents/call-limits.js";
import { deadModelRecord, modelUsed, recordDeadModel } from "../agents/dead-models.js";
import { isModelUnavailableText, pickModelUnavailableMessage } from "../agents/model-errors.js";
import { agentOwnError } from "../utils/rate-limit-detector.js";
import { resolveRole } from "../config/role-resolver.js";
import { buildReviewerPrompt } from "../prompts/reviewer.js";
import { resolveReviewProfile } from "./profiles.js";
import { parseReviewVerdict } from "./parser.js";
import { detectAvailableAgents, detectHostAgent } from "../utils/agent-detect.js";
import { accountLabel } from "../utils/agent-home.js";
import { claudeAlias } from "../models/claude-newest.js";
import { agentDefaultModel } from "../utils/model-selector.js";
import { saveVerdict, diffHash } from "./verdict-store.js";
import { keptMarkedFiles, summarizeGeneratedFiles } from "./prompt-diff.js";
import { diffFacts, formatDiffFacts } from "./diff-facts.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reportUnparseableVerdict } from "./unparseable-verdict.js";
import { contractMarkProblems, verdictSchemaProblems } from "./verdict-schema.js";
import { detectWorkspace } from "./workspace.js";
import { branchOf } from "./correction-rounds.js";
import { candidateStatus, pickQuotaFallback, formatCandidateMenu, judgedError, reviewerFailureMessage, withOwnError } from "./reviewer-fallback.js";
import { recordRoleActing } from "./active-panel.js";
import { authorOf, autoFallbackOn, outOfQuota, quotaAnswerOf, reviewerChain, sameAiMark, unknownFamilyOf, withoutLegacyPin } from "./reviewer-backups.js";
import { projectFileReader, splitFindings, unanchoredNote } from "./unanchored-findings.js";
import { DIFF_CLIP_CHARS } from "../prompts/diff-clip.js";
import { batchDiff, MAX_REVIEW_BATCHES } from "./diff-batches.js";
import { settleHistory, wholeFiles } from "./history-check.js";
import { printable } from "../trust/sensitive.js";

// Cross-AI preference when the configured reviewer IS the host or the panel coder, or runs a model of their family.
const CROSS_ORDER = ["codex", "claude", "agy", "opencode", "aider"];

// HU-4990: whose work is under review: the host's and the panel coder's (kj code), with the model the coder runs.
// HU-6104: `coders`, the agents and models kj code ran the card's coder on, each one read as its agent runs it.
const panelOf = (config, hostAgent, coders = null) => {
  const { provider: coder, model: coderModel } = resolveRole(config, "coder");
  const ran = coders?.length ? coders.map((run) => resolveRole({ roles: { coder: run } }, "coder")) : null;
  return { hostAgent, coder, coderModel, coders: ran };
};

/** HU-6104: the declared reviewer and the author it repeats (with its model pin), or null when it repeats none. */
const declaredAuthor = (config, panel) => {
  const { provider, model } = resolveRole(config, "reviewer");
  return { configured: provider, author: provider ? authorOf(provider, { ...panel, model }) : null };
};

/**
 * Pick a reviewer that is NOT the host agent nor the panel coder, nor runs a model of their family.
 * @returns {Promise<string|null>} provider name, or null if none exists.
 */
export async function pickCrossReviewer({ config, hostAgent, logger, detectAgents = detectAvailableAgents, coders = null }) {
  const panel = panelOf(config, hostAgent, coders);
  const { configured, author } = declaredAuthor(config, panel);
  if (configured && !author) return configured;
  // HU-5945 (ADR 0090): one agent for every role is allowed; the verdict is marked, not substituted.
  if (configured && config?.panel?.single_agent === true) {
    logger?.warn?.(`⚠ single-agent panel: reviewer ${configured} is also the ${author}; its verdict is marked as the same AI`);
    return configured;
  }

  const agents = await detectAgents();
  const candidates = agents
    .filter((a) => a.available && !authorOf(a.name, panel))
    .map((a) => a.name);
  const picked = CROSS_ORDER.find((name) => candidates.includes(name)) || candidates[0] || null;
  if (configured && picked) {
    const uses = picked === configured ? `${picked} on its default model` : picked;
    logger?.warn?.(`⚠ reviewer ${configured} is also the ${author}: kj uses ${uses} so no agent reviews its own work`);
  }
  return picked;
}

/** HU-6104: what the review log calls a reviewer: cross-AI only when every family of the review is known. */
const crossLabel = (who, cfg, panel) => {
  const unknown = unknownFamilyOf(who, { ...panel, model: resolveRole(cfg, "reviewer").model });
  return unknown ? `family of ${unknown} unknown, no proof of another AI` : "cross-AI";
};

function noCrossReviewerMessage(config, hostAgent = "unknown") {
  const coder = resolveRole(config, "coder").provider;
  if (!coder) return `cross-AI review requires an agent other than the host (${hostAgent}) — install codex, claude or another supported CLI`;
  return `cross-AI review needs an agent other than the host (${hostAgent}) and the panel coder (${coder}): ` +
    `install another supported CLI (${CROSS_ORDER.join(", ")}) or set roles.reviewer.provider to one`;
}

// HU-5674: a configured backup's AccountsExhaustedError is out of quota too, told by its type.
const needsQuotaFailover = (result, config) =>
  outOfQuota(result) && autoFallbackOn(config);

// The role's model pins, roles.reviewer.model and the legacy reviewer_options.model, belong to the declared provider
// (a codex model name means nothing to copilot): any other reviewer runs on its own default model.
const withoutModelPin = (config) => withoutLegacyPin({ ...config, roles: { ...config?.roles, reviewer: { ...config?.roles?.reviewer, model: null } } });

// HU-4837: a rejection that holds only findings that do not anchor.
const onlyUnanchored = (split) => split.blocking.length === 0 && split.unanchored.length > 0;

// HU-6290: the reviewer's own error, read without the lines of the prompt it was sent, when it says its model is gone; else null.
const retiredModelError = (answer, prompt) => {
  if (answer?.ok) return null;
  const own = agentOwnError({ stderr: answer?.error, input: prompt });
  return isModelUnavailableText(own) ? own : null;
};

/**
 * HU-6290: one attempt of a link (the declared reviewer, a backup or a candidate). When its agent says the model the
 * link pins is retired, kj remembers it and asks the same agent once more without the pin (HU-6329: the store drops it
 * only when every account refused it), so it runs its default one, and that answer, quota included, is the attempt's.
 */
async function onDefaultModelIfRetired(link, prompt, ask, logger) {
  // Read before the call: the agent remembers a retired model while the call fails.
  // HU-6329: claude keeps a newest id it was refused and already went on with its alias: asked again, it would run the same.
  const { model } = resolveRole(link.config, "reviewer");
  const pinned = link.provider === "claude" && claudeAlias(model) ? null : modelUsed(link.provider, model);
  const answer = await ask(link);
  const retired = pinned ? retiredModelError(answer, prompt) : null;
  if (!retired) return answer;
  // Not remembered (a read-only home), the agent would run the same model again: its answer stands.
  if (!recordDeadModel({ provider: link.provider, model: pinned, reason: pickModelUnavailableMessage(retired) })) return answer;
  logger?.warn?.(`⚠ reviewer ${link.provider}: model "${pinned}" is retired; asking ${link.provider} once more on its default model`);
  const second = await ask({ ...link, config: withoutModelPin(link.config) });
  // The verdict names the model that took over: the alias's when the default was refused too, else the default.
  return { ...second, substituteModel: second.substituteModel ?? agentDefaultModel(link.provider) ?? second.model };
}

// KJC-TSK-0730 — quota failover: exhausted quota is not a review failure,
// it is a provider outage. One retry with an authenticated candidate
// (loud notice, never silent), or an actionable menu. Never the host nor
// the panel coder: no agent reviews its own work. HU-4837: asked again from a
// fallback, the declared reviewer is already known out of quota, so it is skipped too.
// HU-5674: nor is a configured backup (`tried`): each one is out of quota by the time the candidates are asked.
async function quotaFailover({ reviewer, declared = reviewer, tried = [], panel, config, logger, candidateStatusFn, attempt }) {
  const statuses = await candidateStatusFn();
  // A candidate runs on its own default model (withoutModelPin), so it is judged by that one's family.
  const authors = statuses.map((s) => s.name).filter((name) => authorOf(name, panel));
  const fallback = pickQuotaFallback(statuses, { exclude: [reviewer, declared, ...tried, ...authors].filter(Boolean) });
  if (!fallback) {
    throw new Error(
      `reviewer ${reviewer} sin cuota y ningún candidato autenticado con adaptador.\n` +
      formatCandidateMenu(statuses, { exclude: authors })
    );
  }
  logger?.warn?.(
    // HU-4525: the substitution never sticks, so nothing has to be undone once the quota is back.
    `⚠ reviewer ${reviewer} sin cuota → usando ${fallback} SOLO en esta invocación; ` +
    `the next review tries ${declared} again. Do not pin ${fallback} in the config for this (KJC-TSK-0730).`
  );
  // HU-5674: a candidate has no place in the configured chain, so out of quota on a follow-up it hands over to no backup.
  const link = { provider: fallback, config: withoutModelPin(config) };
  return { result: await attempt(link), link };
}

/**
 * The reviewer of a card's work and how kj asks it, one way for every question (HU-6351: runOneShotReview's and askCrossReviewer's): the
 * panel's, never the AI that wrote the work, then its backups, its candidates and its default model when its pin is retired.
 */
async function reviewerSeat({
  config, logger, projectDir, coders = null, reviewerOverride = null, env = process.env, verdictOf,
  hostAgent = detectHostAgent(), createAgentFn = createAgent, detectAgents = detectAvailableAgents, candidateStatusFn = candidateStatus,
}) {
  // The override skips the author check on purpose: third-party reviews only (KJC-TSK-1075), never stored, so it unlocks no commit.
  const reviewer = reviewerOverride || await pickCrossReviewer({ config, hostAgent, logger, detectAgents, coders });
  // detectHostAgent() answers null, which would not trigger the default parameter.
  if (!reviewer) throw new Error(noCrossReviewerMessage(config, hostAgent || undefined));

  // HU-5674: roles.reviewer.fallback over the whole review. Who answered is kept as its link (provider, model and
  // place in the chain): out of quota, it hands over to the links after its own, the declared reviewer to the first.
  // HU-6104: a substitute never runs the declared reviewer's model pin, which may be of an author's family; nor does
  // the declared reviewer kept for itself on its default model because its pin repeats an author's family.
  const panel = panelOf(config, hostAgent, coders);
  const declared = declaredAuthor(config, panel);
  const substituted = reviewer !== declared.configured || (declared.author && config?.panel?.single_agent !== true);
  const reviewConfig = !reviewerOverride && declared.configured && substituted ? withoutModelPin(config) : config;
  const { model } = resolveRole(reviewConfig, "reviewer");
  const declaredSameAi = reviewerOverride ? null : sameAiMark(reviewer, authorOf(reviewer, { ...panel, model }));
  const chain = reviewerChain(reviewConfig, { reviewer, ...panel, logger, declaredSameAi });

  const attempt = async (who, cfg, prompt) => {
    // KJC-TSK-1344: with two subscriptions per CLI, say which account reviews.
    const account = accountLabel(who, { env });
    logger?.info?.(`kj review: host=${hostAgent || "none"} → reviewer=${who} (${crossLabel(who, cfg, panel)})${account ? ` [${account}]` : ""}`);
    const answer = await traceActivity(createAgentFn(who, cfg, logger), { name: who, role: "reviewer", projectDir, logger, config: cfg }).reviewTask({ prompt, role: "reviewer", verdictOf, ...callLimits(config) });
    return withOwnError(answer, prompt); // HU-6307: quota and sign-in are judged on the reviewer's own error
  };

  // HU-4837: every question to the reviewer, the one asked again included, fails over the same
  // way on exhausted quota, and its verdict names the reviewer that actually answered it.
  const answerFrom = async (from, promptOf) => {
    // HU-6290: each link's attempt, a backup's and a candidate's too, is asked once more on its default model when its pin is retired.
    const run = async (link) => {
      const prompt = await promptOf(link.provider);
      return onDefaultModelIfRetired(link, prompt, (asked) => attempt(asked.provider, asked.config, prompt), logger);
    };
    const answer = await run(from).catch(quotaAnswerOf);
    const walked = await chain.walk({ from, answer, run });
    const { result, link } = needsQuotaFailover(walked.result, config)
      ? await quotaFailover({ reviewer: walked.link.provider, declared: reviewer, tried: chain.backups(), panel, config, logger, candidateStatusFn, attempt: run })
      : walked;
    if (!result?.ok) {
      throw new Error(reviewerFailureMessage(link.provider, result?.error, { account: accountLabel(link.provider, { env }), ownError: judgedError(result) }));
    }
    return { result, link };
  };
  return { reviewer, panel, chain, attempt, answerFrom };
}

/** HU-6351: a question to the reviewer kj review would pick for the card's work (`coders`: coderRuns), which binds to no diff and stores no verdict; its answer's text, or a throw that says why there is none. */
export async function askCrossReviewer({ prompt, recordActive = recordRoleActing, ...opts }) {
  const { reviewer, chain, answerFrom } = await reviewerSeat(opts);
  const { result, link } = await answerFrom(chain.declared, () => prompt);
  recordActive({ role: "reviewer", declared: reviewer, acting: link.provider });
  return result.output;
}

/**
 * Review a raw diff with a cross-AI reviewer and persist the verdict.
 * @returns {Promise<object>} the stored verdict record.
 */
export async function runOneShotReview({
  diff, task, config, logger, projectDir,
  // KJC-TSK-0838: what the sonar pre-gate saw, persisted with the verdict.
  sonar = null,
  // KJC-TSK-0849 (ADR 0010): what the session's RAG ledger proved, same place.
  rag = null,
  // BOOT-D (KJC-TSK-0863): the walkthrough of what a person sees, same place.
  ui = null,
  hostAgent = detectHostAgent(),
  createAgentFn = createAgent,
  detectAgents = detectAvailableAgents,
  candidateStatusFn = candidateStatus,
  // KJC-TSK-1075: a third-party PR is not the host's own work, so the reviewer
  // it names runs even if it is the host; and nothing is stored, so the
  // review can never unlock a commit of one's own.
  reviewerOverride = null,
  persist = true,
  env = process.env,
  // KJC-TSK-1272: skills resolved by the caller (a third-party repo's stack) instead of the project's.
  skills = null,
  // HU-4032: what the reviewer reads when it is less than the diff; the verdict still binds to the whole diff.
  shown = null,
  // HU-5201: the whole diff as it is read (the base's attributes); the hash stays on `diff`.
  rendered = diff,
  // HU-4976: data the BASE branch marks generated; one summary line each in the prompt.
  generated = [],
  // HU-4524: which agent acted as reviewer, for kj stage.
  recordActive = recordRoleActing,
  // HU-5708: the task carries the card's signed contract, so each blocking finding must carry its contract mark.
  contract = false,
  // HU-6057: the merge whose resolution is reviewed ({ parents }), saved with the verdict and its event; null for none.
  merge = null,
  // HU-5937: the two commits a reviewed `A..B` runs between ({ from, to }, rangeBinding), saved with the verdict; null for none.
  range = null,
  // HU-5937: the ids of the PR's review threads the prompt showed; only those count in an approval's solvedThreads.
  shownThreads = [],
  // HU-6104: the agents and models kj code ran the card's coder on ([{ provider, model }]); null: the declared coder wrote it.
  coders = null,
  // HU-6153: a bound range whose net diff is empty is reviewed on the own diff of its start commit(s), which the task carries. HU-6379: or on
  // how its merges of the base were solved, which `rendered` or the task show.
  ownDiffShown = false,
  // HU-6401: the own diffs of a range's start commits and what its later commits changed ({ own, later }, settleHistory); null for none.
  history = null,
  // HU-6269: "kj-contract" when card-first let kj's own contract review through; its --check reads it.
  cardFirst = null,
  // HU-6296: the project's review rules of the base branch ({ path, text, edited }), in every prompt; null for none.
  projectRules = null,
}) {
  if ((!diff || !diff.trim()) && !(ownDiffShown && range)) {
    throw new Error("nothing to review — the diff is empty (stage your changes or pass --range)");
  }

  const { reviewer, panel, chain, attempt, answerFrom } = await reviewerSeat({ config, logger, projectDir, coders, reviewerOverride, env, verdictOf: verdictWordOf, hostAgent, createAgentFn, detectAgents, candidateStatusFn });

  const { rules } = await resolveReviewProfile({ mode: "standard", projectDir });
  // KJC-TSK-1380 (#3207): facts computed without a model; the reviewer starts from them.
  const facts = diffFacts(rendered, { readFile: (p) => readFileSync(join(projectDir || process.cwd(), p), "utf8") });
  // KJC-BUG-0347: generated files summarized; the verdict still binds to the full diff.
  const shownText = summarizeGeneratedFiles(shown ?? rendered, generated);
  // HU-6290: the prompt is built apart from the call, so that a failed attempt is read without the prompt it sent.
  const promptFor = async (who, note, text, batch) => await buildReviewerPrompt({
    task: task || "Review the following diff for correctness, security and maintainability.",
    diff: text, reviewRules: rules, mode: "standard", provider: who, projectDir, roleSkillBlock: skills,
    factsBlock: factsBlockFor(facts, batch),
    // HU-6113: the marked data this prompt keeps whole is named, so its wording is not judged.
    capturedFiles: keptMarkedFiles(text, generated),
    projectRules,
  }) + note;
  const ask = async (from, note = "", text = shownText, batch = null) => {
    const { result, link } = await answerFrom(from, (who) => promptFor(who, note, text, batch));
    const activeReviewer = link.provider;
    // A third-party review stores nothing, the panel included.
    if (persist) recordActive({ role: "reviewer", declared: reviewer, acting: activeReviewer });
    // KJC-BUG-0146, second half: parseMaybeJsonString only PARSES — it returns whatever JSON came
    // back, wrapper and all. Yesterday's fix taught normalizeReviewPayload to unwrap {ok, result},
    // but this path never called it, so the bug survived with a green test on the wrong function.
    // A test can only prove the code it actually exercises.
    return { link, substitute: result.substituteModel, parsed: await parseVerdictAnswer(result, { config, projectDir, diff, reviewer: activeReviewer, contract }) };
  };

  // HU-4837: what does not anchor is kept apart; a rejection made only of it is asked again once.
  const readFile = projectFileReader(projectDir);
  const splitOf = (verdict) => (verdict.approved ? { blocking: [], unanchored: [] } : splitFindings(verdict.blocking_issues, { diff: rendered, readFile }));
  // HU-6401: in a batch, a finding a later commit of the range may have fixed is checked by the reviewer that gave it; an exempt one blocks with no anchor in the final files.
  const settle = async (answer, batch) => {
    if (!history || !batch) return { ...answer, split: splitOf(answer.parsed) };
    const askAgain = (prompt) => onDefaultModelIfRetired(answer.link, prompt, (asked) => attempt(asked.provider, asked.config, prompt), logger);
    const { verdict: parsed, toAnchor, exempt } = await settleHistory(answer.parsed, { whole: batch.whole, net: batch.net, history, ask: askAgain });
    const { blocking, unanchored } = splitOf({ ...parsed, blocking_issues: toAnchor });
    return { ...answer, parsed, split: { blocking: [...blocking, ...exempt], unanchored } };
  };
  const reviewText = async (text, batch = null) => {
    let settled = await settle(await ask(chain.declared, "", text, batch), batch);
    if (onlyUnanchored(settled.split)) settled = await settle(await ask(settled.link, unanchoredNote(settled.split.unanchored), text, batch), batch);
    const { link, substitute, parsed, split } = settled;
    const ran = resolveRole(link.config, "reviewer").model;
    // HU-6163 (codex on #6178): the model it reviewed with, as its agent passes it on (null: its default), kept with the verdict;
    // HU-6329: the one that took over a refused one, now or remembered; the family and the same-AI mark are judged on it.
    const pin = link.config?.roles?.reviewer?.model || link.config?.reviewer_options?.model;
    const refused = Boolean(substitute || deadModelRecord(link.provider, pin));
    const activeModel = substitute ?? (refused ? agentDefaultModel(link.provider) : null) ?? modelUsed(link.provider, ran);
    const judged = { ...panel, model: refused ? activeModel : ran };
    const sameAi = refused && !reviewerOverride ? sameAiMark(link.provider, authorOf(link.provider, judged)) : link.sameAi ?? null;
    return { activeReviewer: link.provider, activeModel, sameAi, unknownFamily: unknownFamilyOf(link.provider, judged), parsed, split };
  };

  // HU-4907: a diff larger than one prompt is reviewed whole, in batches of whole files.
  const plan = shown ? null : planBatches(shownText, logger);
  const { activeReviewer, activeModel, batchReviewers, sameAi, unknownFamily, parsed, split } = plan
    ? mergeBatches(await reviewEach(plan, reviewText), plan.coverage, reviewer)
    : await reviewText(shownText);

  const record = await verdictRecord(parsed, { reviewer: activeReviewer, model: activeModel, hostAgent, projectDir, sonar, rag, ui, merge, range });
  const solved = parsed.approved && Array.isArray(parsed.solvedThreads) ? [...new Set(parsed.solvedThreads)].filter((id) => shownThreads.includes(id)) : [];
  if (solved.length) record.solvedThreads = solved; // any id the prompt did not show is dropped
  if (sameAi) record.same_ai = sameAi;
  if (cardFirst) record.cardFirst = cardFirst;
  // HU-6104: an agent of a family nobody knows proves no other AI; the verdict says so, as same_ai says a repeated one.
  if (!reviewerOverride && unknownFamily) record.family_unknown = `kj cannot tell the model family of ${unknownFamily}`;
  if (!parsed.approved) {
    record.issues = split.blocking;
    record.unanchored = split.unanchored;
    if (onlyUnanchored(split)) record.reason = "unanchored-only";
  }
  if (plan) Object.assign(record, { coverage: plan.coverage, batches: plan.batches.length, batchReviewers });
  if (facts.length > 0) record.facts = facts;
  return persist ? saveVerdict(projectDir, diff, record) : record;
}

/** The batches of a text too large for one prompt, or null when it fits (or has no file to cut at). */
function planBatches(text, logger) {
  if (text.length <= DIFF_CLIP_CHARS) return null;
  const plan = batchDiff(text, { limit: DIFF_CLIP_CHARS, maxBatches: MAX_REVIEW_BATCHES });
  if (plan.coverage.files.total === 0) return null;
  logger?.info?.(`kj review: the diff is larger than one reviewer prompt, reviewed whole in ${plan.batches.length} batch(es)`);
  return plan;
}

async function reviewEach({ batches, coverage }, reviewText) {
  const results = [];
  for (const [i, batch] of batches.entries()) {
    results.push(await reviewText(batch.text, { files: batch.files, whole: wholeFiles(batch, { batches, coverage }), net: batch.text, index: i + 1, total: batches.length }));
  }
  return results;
}

/** HU-4944: facts about files a batch does not show make the reviewer reject it as an incomplete diff. */
function factsBlockFor(facts, batch) {
  if (!batch) return formatDiffFacts(facts);
  const note = `This prompt shows batch ${batch.index} of ${batch.total} (files: ${batch.files.map(printable).join(", ")}); the diff's other files are reviewed in other prompts.`;
  return formatDiffFacts(facts.filter((f) => !f.file || batch.files.includes(f.file)), note);
}

// HU-4976: what is said of a file left out follows why it was left out.
const UNREVIEWED = {
  "too-large": (file) => ({
    description: `${file} has a change larger than one reviewer prompt: kj could not show it to the reviewer, so it is not reviewed. Split the change.`,
    suggested_fix: "Split the change so each file's diff fits one prompt.",
  }),
  "batch-cap": (file) => ({
    description: `${file} was left out: the diff needs more than ${MAX_REVIEW_BATCHES} reviewer prompts and this file did not fit in them, so it is not reviewed. Split the change into smaller PRs, or mark data files (not code) as linguist-generated in .gitattributes on the base branch, in a PR of its own, so the reviewer gets a summary.`,
    suggested_fix: "Split the change into smaller PRs, or mark data files linguist-generated in .gitattributes.",
  }),
};

const unreviewedIssue = (file, n, reason) => ({
  id: `unreviewed-${n + 1}`, severity: "high", category: "correctness", file, line: 1,
  ...UNREVIEWED[reason](printable(file)),
});

const minConfidence = (values) => {
  const known = values.filter((v) => typeof v === "number");
  return known.length > 0 ? Math.min(...known) : null;
};

/**
 * HU-6163 (codex on #6178): each reviewer and model that reviewed a batch, once, in the order they first answered. The
 * record's own reviewer is the last batch's: a backup that answered an earlier one stays named, so it never arbitrates.
 */
const batchReviewersOf = (results) => [...new Map(results
  .map(({ activeReviewer: reviewer, activeModel: model }) => [JSON.stringify([reviewer, model]), { reviewer, model }])).values()];

/** HU-6263: the ids of a batch (whole words) become the new ones in its prose; an id that is no finding of the batch stays. */
function reword(text, ids) {
  if (typeof text !== "string" || ids.size === 0) return text;
  const names = [...ids.keys()].map((id) => id.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  return text.replaceAll(new RegExp(`(?<![\\w-])(?:${names.join("|")})(?![\\w-])`, "g"), (id) => ids.get(id));
}

const relabel = (finding, ids, id) => ({ ...finding, id, description: reword(finding.description, ids), suggested_fix: reword(finding.suggested_fix, ids) });

/** HU-6263: every finding of the joined verdict gets its own id: blocking in batch order, the files left out, then the unanchored. */
function renumberBatches(results, unreviewed) {
  if (results.length < 2) { // nothing is joined: the reviewer's own ids stand
    const [only] = results;
    return {
      summaries: results.map((r) => r.parsed.summary || r.parsed.raw_summary || ""),
      blockingIssues: [...(only?.parsed.blocking_issues ?? []), ...unreviewed],
      split: { blocking: [...(only?.split.blocking ?? []), ...unreviewed], unanchored: only?.split.unanchored ?? [] },
    };
  }
  let count = 0;
  const maps = results.map(() => new Map());
  const take = (i, finding) => {
    const id = `R-${++count}`;
    if (finding.id != null && !maps[i].has(String(finding.id))) maps[i].set(String(finding.id), id);
    return id;
  };
  const blockingIds = results.map((r, i) => r.split.blocking.map((f) => take(i, f)));
  const leftOut = unreviewed.map((f) => relabel(f, new Map(), `R-${++count}`));
  const unanchoredIds = results.map((r, i) => r.split.unanchored.map((f) => take(i, f)));
  const each = (list, ids, i) => list.map((f, k) => relabel(f, maps[i], ids[k]));
  const raw = (v, i) => (v.blocking_issues ?? []).map((f) => relabel(f, maps[i], maps[i].get(String(f.id)) ?? f.id));
  return {
    summaries: results.map((r, i) => reword(r.parsed.summary || r.parsed.raw_summary || "", maps[i])),
    blockingIssues: [...results.flatMap((r, i) => raw(r.parsed, i)), ...leftOut],
    split: {
      // The files no prompt could hold are blocking as they are: they anchor to no hunk by design.
      blocking: [...results.flatMap((r, i) => each(r.split.blocking, blockingIds[i], i)), ...leftOut],
      unanchored: results.flatMap((r, i) => each(r.split.unanchored, unanchoredIds[i], i)),
    },
  };
}

/** One verdict from every batch: approved only when each batch is and no file was left out. */
function mergeBatches(results, coverage, reviewer) {
  const unreviewed = coverage.unreviewed.map((file, n) => unreviewedIssue(file, n, coverage.unreviewedReasons[file]));
  const verdicts = results.map((r) => r.parsed);
  const renumbered = renumberBatches(results, unreviewed);
  const parsed = {
    approved: verdicts.every((v) => v.approved) && !coverage.truncated,
    blocking_issues: renumbered.blockingIssues,
    non_blocking_suggestions: verdicts.flatMap((v) => v.non_blocking_suggestions ?? []),
    summary: renumbered.summaries.filter(Boolean).join("\n"),
    confidence: minConfidence(verdicts.map((v) => v.confidence)),
    // Each batch sees only its own files: the union of what they name; a batch with no array adds nothing.
    solvedThreads: [...new Set(verdicts.flatMap((v) => (Array.isArray(v.solvedThreads) ? v.solvedThreads : [])))],
  };
  const { split } = renumbered;
  const unknownFamily = results.find((r) => r.unknownFamily)?.unknownFamily ?? null;
  const last = results.at(-1);
  return { activeReviewer: last?.activeReviewer ?? reviewer, activeModel: last?.activeModel, batchReviewers: batchReviewersOf(results), sameAi: results.find((r) => r.sameAi)?.sameAi ?? null, unknownFamily, parsed, split };
}

// HU-5441: only the word reaches the usage record, never the reviewer's prose.
const VERDICT_WORD = new Map([[true, "approved"], [false, "rejected"]]);
const verdictWordOf = (result) => VERDICT_WORD.get(parseReviewVerdict(result?.output)?.approved) ?? null;

async function parseVerdictAnswer(result, { config, projectDir, diff, reviewer, contract }) {
  const parsed = parseReviewVerdict(result.output);
  if (!parsed || typeof parsed.approved !== "boolean") {
    // KJC-BUG-0146: keep the answer. Throwing it away is what left eight occurrences undiagnosed.
    throw new Error(await reportUnparseableVerdict({ projectDir, reviewer, output: result.output, hash: diffHash(diff) }));
  }
  // HU-4833: parseable is not valid. A verdict that breaks its schema is a refusal, never a pass.
  const problems = verdictProblems(parsed, { config, contract });
  if (problems.length > 0) {
    const saved = await reportUnparseableVerdict({ projectDir, reviewer, output: result.output, hash: diffHash(diff) });
    // HU-6269: the reviewer's own words travel with the refusal, so kj's contract commit can say why.
    const words = { summary: parsed.summary, issues: Array.isArray(parsed.blocking_issues) ? parsed.blocking_issues : [] };
    throw Object.assign(new Error(`reviewer ${reviewer} answered a verdict that breaks its schema:\n- ${problems.join("\n- ")}\n${saved}`), { schemaRefusal: words });
  }
  return parsed;
}

/** require_schema: false keeps the old, unchecked path (HU-4833), except a signed contract's marks: those are checked either way (HU-5708). */
function verdictProblems(parsed, { config, contract }) {
  if (config?.reviewer_options?.require_schema !== false) return verdictSchemaProblems(parsed, { contract });
  return contract ? contractMarkProblems(parsed) : [];
}

async function verdictRecord(parsed, { reviewer, model, hostAgent, projectDir, sonar, rag, ui, merge, range }) {
  return {
    verdict: parsed.approved ? "approved" : "rejected",
    reviewer,
    // HU-6163 (codex on #6178): the model it reviewed with (null: its default); Solomon judges the reviewer by it.
    ...(model === undefined ? {} : { model }),
    host: hostAgent || null,
    // KJC-TSK-0680: where the review ran — makes any isolation claim auditable.
    workspace: await detectWorkspace(projectDir),
    // KJC-TSK-1017: the branch lets an approval count the corrections before it.
    branch: await branchOf(projectDir),
    issues: parsed.blocking_issues || [],
    suggestions: parsed.non_blocking_suggestions || [],
    summary: parsed.summary || parsed.raw_summary || "",
    ...(sonar ? { sonar } : {}),
    ...(rag ? { rag } : {}),
    // BOOT-D (KJC-TSK-0863): the walkthrough of what a person sees travels with
    // the verdict, bound to this diff, like the other two proofs.
    ...(ui ? { ui } : {}),
    // HU-6057: born bound to its merge, so no approval of a merge's resolution ever exists without it.
    ...(merge ? { merge } : {}),
    // HU-5937: born bound to its range, so it stands for a commit judged with the commits on top of it only over those two commits.
    ...(range ? { range } : {}),
    confidence: parsed.confidence ?? null,
  };
}
