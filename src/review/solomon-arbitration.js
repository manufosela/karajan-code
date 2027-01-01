/**
 * Solomon arbitration (AB-E, KJC-TSK-0651) — when the brain (host agent)
 * disagrees with the reviewer's verdict, a THIRD AI arbitrates and its
 * ruling is recorded in the verdict store, tied to the exact diff.
 *
 * Hard rules:
 *  - brain ≠ reviewer ≠ solomon. Two-agent machines get an actionable
 *    error — self-arbitration would void the whole point.
 *  - Security issues under dispute are NEVER overridable (inherited from the
 *    pipeline's Solomon): the arbiter is not even consulted. An undisputed one
 *    (--finding disputes another) is not arbitrated and keeps blocking.
 *    Those of earlier rounds, and those that did not anchor to the code (HU-5497),
 *    reach the arbiter as a checklist: it approves only if the diff fixes them.
 *  - An approve ruling writes an approved verdict (`solomon:<agent>`) for
 *    the same diff hash, so the pre-commit gate opens structurally; a
 *    reject keeps it closed. Both record the full conflict for audit.
 *  - HU-5497: Solomon never rules on a diff no reviewer saw. At the 3-rejection
 *    gate a staged diff with no verdict gets no ruling: Solomon rules on the loop's
 *    last rejection, reading the diff that review kept, and records the ruling on it.
 *    One recorded before kj kept diffs is ruled on its findings, and no approval of it opens a gate.
 *  - HU-6366: a deterministic gate's rejection is not arbitrated either, but for the red tests a card's cycle brings at
 *    its third rejection: he rules which side must change, the tests or the code, and only their passing opens the gate.
 */
import { createAgent } from "../agents/index.js";
import { traceActivity } from "../agents/activity.js";
import { parseMaybeJsonString, agentAnswerText } from "./parser.js";
import { detectAvailableAgents, detectHostAgent } from "../utils/agent-detect.js";
import { diffHash, loadVerdict, saveVerdictAt } from "./verdict-store.js";
import { summarizeGeneratedFiles } from "./prompt-diff.js";
import { loopOfBranch, SOLOMON_AFTER_REJECTIONS } from "./correction-rounds.js";
import { reviewId } from "./review-events.js";
import { GATE_REVIEWERS } from "./gate-reviewers.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { callLimits, whyGone } from "../agents/call-limits.js";
import { quotaAnswerOf, takesOver } from "./reviewer-backups.js";
import { judgedError, withOwnError } from "./reviewer-fallback.js";
import { backupConfig, pickedLast, solomonBackups } from "./solomon-backups.js";
import { arbiterCandidates, arbiterConfig, arbiterRepeat, coderSide, repeatMark, reviewSides, sideName } from "./solomon-family.js";
import { loopContract, writeLoopReports } from "./loop-stop-reports.js";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { readContract } from "../test/contract.js";
import { projectFileReader } from "./unanchored-findings.js";
import { commitSizeBlock } from "./commit-size-note.js";
import { dataBlock } from "../hu/role-answer.js";
import { printable } from "../trust/sensitive.js";

/** HU-5497: said in place of the diff when the review under dispute was recorded before kj kept rejected diffs. */
const NOT_KEPT = "(not kept: this review was recorded before kj kept the diffs it rejects; rule on its findings)";

/**
 * HU-5497: what Solomon rules on: the staged diff's own rejection or, at the 3-rejection gate with a staged
 * diff that has no verdict, the loop's last rejection, never the staged diff. `hash` is where the ruling is
 * recorded; `shown` is the diff the reviewer rejected, generated files summarized (KJC-BUG-0347); `read` says
 * Solomon reads that diff, false for a review recorded before kj kept the diffs it rejects.
 */
async function disputeOf(projectDir, diff, loop) {
  const hash = diffHash(diff);
  const own = await loadVerdict(projectDir, hash);
  if (own) return own.verdict === "rejected" ? { verdict: own, hash, shown: summarizeGeneratedFiles(diff), read: true } : null;
  if (loop.length < SOLOMON_AFTER_REJECTIONS) return null;
  const last = loop.at(-1);
  const read = typeof last.diff === "string";
  return { verdict: last, hash: last.diffHash, shown: read ? last.diff : NOT_KEPT, read };
}

/** HU-5831 (codex on #5898): whether kj solomon has a reviewed rejection to rule on for this diff, as disputeOf finds it. */
export async function hasDispute(projectDir, diff) {
  const { loop } = await loopOfBranch(projectDir);
  return (await disputeOf(projectDir, diff, loop)) !== null;
}

/**
 * HU-5497: why no ruling can open the gate, or null: a kj gate's rejection binds the whole verdict, a security
 * finding binds when it is disputed. An undisputed one is not arbitrated: it stays among the findings that block.
 * One that did not anchor is unverified and joins Solomon's security checklist.
 */
function bindingReason(verdict, disputed) {
  if (GATE_REVIEWERS.has(verdict.reviewer)) {
    return `${verdict.reviewer} is a deterministic gate: its rejection binds every ruling, fix it`;
  }
  const security = disputed.filter((issue) => securityReason(issue));
  if (security.length === 0) return null;
  return `security issues are never overridable, fix them: ${security.map(describeSecurityIssue).join("; ")}`;
}

/**
 * HU-5497: every acceptance criterion and acceptance test of the branch's card (as card-first resolves it),
 * read through its card context; null without any. One entry left out is a criterion Solomon rules without seeing.
 */
async function cardCriteria(projectDir, card) {
  // HU-5537: card-first's `id` is the local HU it matched, whichever ref (external too) the branch names.
  const ref = card?.id ?? card?.ref;
  const context = ref ? await resolveCardContext({ projectDir, ref, local: Boolean(card.id) }) : null;
  const entries = [...(context?.acceptanceTests ?? []), ...(context?.tests ?? [])];
  return entries.length > 0 ? entries.map((entry) => entry.content).join("\n\n") : null;
}

/** HU-5497: a round of the loop as Solomon reads it; the findings that did not anchor to the code travel apart, unverified. */
const roundOf = (record, issues = record.issues ?? []) => ({ reviewer: record.reviewer, issues, unverified: record.unanchored ?? [] });

/** HU-5497 (codex on #5499): a round's findings that did not anchor to the code, each marked unverified. */
const unverifiedOf = (record) => (record.unanchored ?? []).map((issue) => ({ ...issue, unverified: true }));

/**
 * HU-5497 (codex on #5499): the security findings Solomon must settle before approving: the disputed review's and every
 * earlier round's, anchored or not. A missing anchor proves no fix, so the unanchored join them, marked unverified.
 */
function loopSecurity({ verdict, disputed, earlier }) {
  const earlierFindings = earlier.flatMap((round) => [...(round.issues ?? []), ...unverifiedOf(round)]);
  return [...disputed, ...unverifiedOf(verdict), ...earlierFindings].filter((issue) => securityReason(issue));
}

/** HU-5497: the prompt's security rule, none without a security finding; an unverified one is settled like the others. */
function securityRule(security) {
  if (security.length === 0) return [];
  const rule = "Security findings are never overridable: approve only if this diff fixes every security finding of the loop listed below; verify each one against the diff, and while one stays open, do not approve.";
  const unverified = 'One marked "unverified": true did not anchor to the code, which proves neither that it is wrong nor that this diff fixed it: settle it against the diff like the others, and do not approve while its concern may still hold.';
  return security.some((issue) => issue.unverified) ? [rule, unverified] : [rule];
}

const HUMAN_RULING = '"human" = only a person can settle it: "recommendation", never blank, is what you recommend them.';
const rulingFormat = (sides) => [
  'Return only one JSON object: {"ruling":"approve"|"reject"|"new_approach"|"human","reasoning":string,"approach":string,"recommendation":string}.',
  sides,
  '"new_approach" = a new approach that answers both sides: "approach" is its complete task for the coder.', HUMAN_RULING,
].join(" ");

/** What he rules on: a reviewer's rejection or (HU-6366) the diff's own tests, still red. */
const ON_REVIEW = [
  "The reviewer REJECTED a diff; the orchestrating brain DISAGREES. Look for the optimal solution, not a winner: both sides can be right.",
  "Never approve to save time or effort — only if the reviewer's objections are genuinely wrong or immaterial for this diff.",
  rulingFormat('"approve" = the brain is right, the diff may ship as-is. "reject" = the reviewer is right, the coder must fix the issues.'),
];
const ON_RED_TESTS = [
  "The diff's own tests still FAIL after the coder's retries: rule which side is wrong by the card's criteria, the tests or the code. Look for the optimal solution, not a winner.",
  "No ruling opens the test gate: the diff ships only once its tests pass.",
  rulingFormat('"approve" = the code is right, the tester must fix the tests. "reject" = the tests are right, the coder must make them pass.'),
];

const securitySection = (security) => (security.length === 0 ? [] : [
  "",
  "## Security findings of every round of the loop: verify each one against the diff",
  JSON.stringify(security, null, 2),
]);

function solomonPrompt({ verdict, disputed, findingId, earlier, criteria, position, shown, redTests }) {
  // HU-5497: the disputed findings' security ones bind before Solomon; those of every round of the loop reach it, to verify.
  // HU-6366: none on red tests: an approval ships nothing, so it settles no finding.
  const security = redTests ? [] : loopSecurity({ verdict, disputed, earlier });
  return [
    "You are Solomon, the neutral arbiter between two AIs in a coding workflow.",
    ...(redTests ? ON_RED_TESTS : ON_REVIEW),
    ...(findingId ? ["Rule on this one finding only: the reviewer's other findings are not in dispute."] : []),
    ...securityRule(security),
    'A finding under "unverified" did not anchor to the code (its file or line is not there): check it in the diff before you weigh it.',
    ...(criteria ? ["", "## The card's acceptance criteria and tests", criteria] : []),
    "", "## The rejected review", JSON.stringify(roundOf(verdict, disputed), null, 2),
    ...securitySection(security),
    "", "## The earlier rejected rounds of the branch's review loop, oldest first (context: you rule on the review above)",
    JSON.stringify(earlier.map((r) => roundOf(r)), null, 2),
    "", "## Brain's position", position,
    "", "## The diff the reviewer rejected", shown,
  ].join("\n");
}

function parseRuling(result, solomon) {
  const parsed = parseMaybeJsonString(agentAnswerText(result.output));
  // HU-5923 (ADR 0090): "human" stops the card's cycle for a person: without what Solomon recommends them it is no ruling.
  const recommendation = parsed?.ruling === "human" && typeof parsed.recommendation === "string" ? parsed.recommendation.trim() : undefined;
  const valid = parsed?.ruling === "human" ? Boolean(recommendation) : ["approve", "reject", "new_approach"].includes(parsed?.ruling);
  if (!valid) throw new Error(`solomon ${solomon} returned no parseable ruling`);
  if (parsed.ruling !== "new_approach") return { ...parsed, approach: undefined, recommendation };
  const approach = typeof parsed.approach === "string" ? parsed.approach.trim() : "";
  if (!approach) {
    throw new Error(`solomon ${solomon} ruled new_approach with no approach text: refused, a new approach needs its task`);
  }
  return { ...parsed, approach };
}

// KJC-BUG-0526 (#3632): rce only as a whole word (not source/force), plus the phrase spelled out.
// HU-6171: auth, but not the words for an author (author, authors, authored,
// authoring, coauthor, authorOf); authority, authorize and the rest still match.
// HU-6182: nor authoritative / authoritatively (non-authoritative too).
const SECURITY_PATTERN = /injection|xss|csrf|secret|credential|password|token leak|auth(?!or(?:s|ed|ing|of)?\b|oritative(?:ly)?\b)(entication|orization)?|crypt|session|sanitiz|traversal|\brce\b|remote code execution/i;

// The category decides when the finding carries one (part of the reviewer's
// JSON schema since AB-E): "security" is security, any other non-empty
// category is not, whatever its text says (KJC-BUG-0561). Only a finding with
// no category (missing, null or blank: verdicts recorded before the schema
// carried categories) falls back to the free-text pattern, fail-closed.
// KJC-BUG-0476 (#3137): returns why the issue counts as security, or null.
export function securityReason(issue) {
  const category = typeof issue.category === "string" ? issue.category.trim().toLowerCase() : "";
  if (category === "security") return "category security";
  if (category) return null;
  const match = SECURITY_PATTERN.exec(`${issue.id || ""} ${issue.description || ""}`);
  return match ? `matches "${match[0]}"` : null;
}

const describeSecurityIssue = (issue) =>
  `${issue.id || "?"} (${securityReason(issue)}): ${String(issue.description || "").slice(0, 160)}`;

export async function pickThirdParty({ config, hostAgent, reviewerAgent, reviewers = [reviewerAgent], detectAgents = detectAvailableAgents }) {
  const agents = await detectAgents();
  // HU-6163: judged by the model family each agent runs: another family first, one repeating a family of the loop last.
  const installed = agents.filter((a) => a.available).map((a) => a.name);
  return arbiterCandidates(config, { hostAgent, reviewers, installed })[0] || soleAgent(config, agents);
}

/**
 * HU-6163: how the picked arbiter runs: on its own default unless it is the declared Solomon. One repeating a family of the
 * loop arbitrates last (pickedLast), said and marked. A sole agent is one of the loop's CLIs: singleAgentMark says so, as before.
 */
async function pickedRun(config, solomon, { hostAgent, reviewers, logger, backups, detectAgents }) {
  const runConfig = arbiterConfig(config, solomon);
  const repeat = arbiterRepeat(config, solomon, { hostAgent, reviewers });
  if (!repeat.family) return { solomon, runConfig, sameAi: null, backups };
  const picked = { provider: solomon, config: runConfig, sameAi: repeatMark(solomon, repeat) };
  const chain = pickedLast(picked, backups, { config, declared: solomon === config?.roles?.solomon?.provider });
  const installed = new Set((await detectAgents()).filter((a) => a.available).map((a) => a.name));
  return firstInstalled(picked, chain, { config, logger, installed });
}

/** The chain's first installed link arbitrates, the rest stays for quota retries: an independent backup before `picked`, said. */
function firstInstalled(picked, chain, { config, logger, installed }) {
  for (let link = chain.next().value; link !== picked; link = chain.next().value) {
    if (!installed.has(link.provider)) continue;
    const pin = link.model ? ` (${link.model})` : "";
    logger?.warn?.(`⚠ ${picked.sameAi}: the solomon backup ${link.provider}${pin}, independent of the loop, arbitrates first`);
    return { solomon: link.provider, runConfig: backupConfig(config, link), sameAi: null, backups: chain };
  }
  logger?.warn?.(`⚠ no agent of another model family can arbitrate: ${picked.sameAi}; it arbitrates, and its ruling is marked as the same AI`);
  return { solomon: picked.provider, runConfig: picked.config, sameAi: picked.sameAi, backups: chain };
}

/** HU-5945 (ADR 0090): in single-agent mode the only installed agent arbitrates too. */
function soleAgent(config, agents) {
  const installed = agents.filter((a) => a.available);
  return config?.panel?.single_agent === true && installed.length === 1 ? installed[0].name : null;
}

/** The ruling of a single agent is the same AI as the host or a reviewer of the loop: said in the record, naming which. */
function singleAgentMark({ config, solomon, hostAgent, reviewers }) {
  if (config?.panel?.single_agent !== true) return null;
  return sameAiMark({ solomon, hostAgent, reviewers, note: " (single agent)" });
}

/** The CLIs of the dispute's sides, each once: a side may be given as `{provider, role}`. */
const sideNames = (reviewers) => [...new Set(reviewers.map(sideName))];

/** Names which AI of the loop the arbiter repeats, or null when it is independent. */
function sameAiMark({ solomon, hostAgent, reviewers, note = "" }) {
  const same = [solomon === hostAgent && "the host", sideNames(reviewers).includes(solomon) && "a reviewer of the loop"].filter(Boolean);
  return same.length ? `${solomon} is also ${same.join(" and ")}${note}` : null;
}

/** The backup already peeked at, then the rest of the same iterator. */
function* chainFirst(first, rest) {
  yield first;
  yield* rest;
}

/**
 * HU-5497: the arbiter is neither the brain nor any reviewer of the loop. HU-5945 (ADR 0090): with no third AI and a
 * backup declared, the DECLARED Solomon (roles.solomon.provider, on its own model) stands in, said and marked as the
 * same AI; out of quota its declared backups follow. With none declared, no arbitration.
 */
async function pickArbiter({ config, hostAgent, reviewers, detectAgents, logger }) {
  // One iterator per arbitration: askSolomon goes on from where this one stops, so no backup is asked twice.
  const backups = solomonBackups(config, { hostAgent, reviewers, logger });
  const solomon = await pickThirdParty({ config, hostAgent, reviewers, detectAgents });
  if (solomon) return pickedRun(config, solomon, { hostAgent, reviewers, logger, backups, detectAgents });
  const first = backups.next().value;
  const declared = config?.roles?.solomon?.provider;
  const agents = await detectAgents();
  const isInstalled = (name) => agents.some((a) => a.available && a.name === name);
  if (first && declared && isInstalled(declared)) {
    const sameAi = sameAiMark({ solomon: declared, hostAgent, reviewers });
    if (sameAi) logger?.warn?.(`⚠ no third AI can arbitrate: the declared solomon arbitrates (${sameAi}), and its ruling is marked as the same AI`);
    return { solomon: declared, runConfig: config, sameAi, backups: chainFirst(first, backups) };
  }
  // The declared Solomon is not installed: the first INSTALLED backup starts, the rest of the iterator stays for quota retries.
  for (let backup = first; backup; backup = backups.next().value) {
    if (isInstalled(backup.provider)) return { solomon: backup.provider, runConfig: backupConfig(config, backup), sameAi: backup.sameAi ?? null, backups };
  }
  throw new Error(
    `arbitration requires a third AI distinct from the brain (${hostAgent || "unknown"}) and the reviewers (${sideNames(reviewers).join(", ")}) — install a third agent CLI`
  );
}

/** HU-5497: at the 3-rejection gate Solomon rules on the whole review: one finding's ruling would reset the loop while the others stay open. */
function refuseFindingAtGate(findingId, loop) {
  if (!findingId || loop.length < SOLOMON_AFTER_REJECTIONS) return;
  throw new Error(`--finding ${findingId}: at the 3-rejection gate Solomon rules on the whole review; run kj solomon without --finding`);
}

/** KJC-TSK-1379 (#3207): with findingId only that finding is disputed; the rest keep blocking. */
function disputedFindings(verdict, findingId) {
  const all = verdict.issues || [];
  const disputed = findingId ? all.filter((issue) => issue.id === findingId) : all;
  if (disputed.length > 1 && findingId) {
    const where = disputed.map((i) => `- ${i.file ?? "no file"}${i.line ? `:${i.line}` : ""}`).join("\n");
    throw new Error(`"${findingId}" names more than one finding of the rejected verdict (an older kj numbered them); no finding can be disputed by it:\n${where}`);
  }
  if (findingId && disputed.length === 0) {
    throw new Error(`no finding "${findingId}" in the rejected verdict; its findings are: ${all.map((i) => i.id).join(", ") || "none"}`);
  }
  return { all, disputed };
}

/**
 * KJC-BUG-0121 layer 3: a binary on PATH is not an OPERATIONAL arbiter (dead account tier, auth, trust).
 * Fail with the way out, not just the wreckage: name the other agents that could arbitrate instead.
 */
async function arbiterFailure({ solomon, result, hostAgent, reviewers, detectAgents }) {
  const names = sideNames(reviewers);
  const others = (await detectAgents())
    .filter((a) => a.available && a.name !== solomon && a.name !== hostAgent && !names.includes(a.name))
    .map((a) => a.name);
  const hint = others.length > 0
    ? `If ${solomon} is not operational on this machine (account tier, auth, workspace trust), set roles.solomon.provider in your kj config to another agent: ${others.join(", ")}.`
    : `No other agent CLI on this machine can arbitrate (needs one distinct from brain "${hostAgent}" and reviewers "${names.join(", ")}") — install a third agent CLI or fix ${solomon}.`;
  return new Error(`solomon ${solomon} failed: ${String(judgedError(result) || "no output").slice(0, 400)}\n${hint}`); // HU-6307: the piece of its own error
}

/** One try: every account out of its limit reads as an out-of-quota answer (kept as `thrown`); any other throw propagates. */
async function tryArbiter({ solomon, prompt, config, logger, projectDir, createAgentFn }) {
  const agent = traceActivity(createAgentFn(solomon, config, logger), { name: solomon, role: "solomon", projectDir, logger, config });
  logger?.info?.(`kj solomon: asking solomon ${solomon}, waiting for its answer`);
  return withOwnError(await agent.reviewTask({ prompt, role: "solomon", ...callLimits(config) }).catch(quotaAnswerOf), prompt); // HU-6307
}

/** HU-5675: Solomon, then while out of quota or past a limit (HU-6350) each configured backup; the answer carries who gave it. */
async function askSolomon({ solomon, runConfig: startConfig, sameAi: startMark = null, backups = solomonBackups(config, { hostAgent, reviewers, logger }), prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewers, detectAgents }) {
  let [arbiter, runConfig, switched, sameAi] = [solomon, startConfig, false, startMark];
  let result;
  for (;;) {
    result = await tryArbiter({ solomon: arbiter, prompt, config: runConfig, logger, projectDir, createAgentFn });
    const backup = result?.ok || !takesOver(result) ? null : backups.next().value;
    if (!backup) break;
    logger?.warn?.(`⚠ solomon ${arbiter} ${whyGone(result)} → its configured backup ${backup.provider}${backup.model ? ` (${backup.model})` : ""} arbitrates in this command`);
    // HU-6163: the picked arbiter, back in the chain after the independent backups, keeps the config it was picked with.
    [arbiter, runConfig, switched, sameAi] = [backup.provider, backup.config ?? backupConfig(config, backup), true, backup.sameAi ?? null];
  }
  if (!result?.ok) {
    if (result?.thrown && !switched) throw result.thrown;
    throw await arbiterFailure({ solomon: arbiter, result, hostAgent, reviewers, detectAgents });
  }
  return { parsed: parseRuling(result, arbiter), solomon: arbiter, sameAi };
}

/**
 * What a ruling leaves on the review under dispute: an approval with no finding left is an approved verdict,
 * which opens the gate for that diff; any other ruling keeps the rejection, with the arbitration on it.
 * HU-5497: so does an approval of a diff Solomon did not read (not kept): its arbitration restarts the loop.
 * HU-6366: and one of a deterministic gate's rejection (red tests): `opens` is false on both.
 */
function rulingRecord({ verdict, arbitration, remaining, solomon, hostAgent, opens, sameAi }) {
  if (!opens) return { ...verdict, arbitration };
  if (remaining.length > 0) return { ...verdict, issues: remaining, arbitration };
  // KJC-BUG-0183: the arbiter judges the reviewer's objections, not the evidence bound to the diff (sonar, rag
  // blocks): computed for this exact hash, it travels with the overriding verdict, or `kj review --check` refuses it.
  const evidence = { ...(verdict.sonar ? { sonar: verdict.sonar } : {}), ...(verdict.rag ? { rag: verdict.rag } : {}) };
  // HU-6057: so does the merge a review of a merge's resolution is bound to, or the ruling would open any commit of that diff;
  // HU-5937: and the range a review of `A..B` is bound to, or the ruling would count for no commit judged with the ones on top of it.
  const bound = { ...(verdict.merge === undefined ? {} : { merge: verdict.merge }), ...(verdict.range ? { range: verdict.range } : {}) };
  const summary = `Arbitration overrode ${verdict.reviewer}'s rejection: ${arbitration.reasoning}`.trim();
  // HU-5492: the branch travels with the ruling, so it resets the branch's rejection count.
  return {
    verdict: "approved", reviewer: `solomon:${solomon}`, host: hostAgent || null, branch: verdict.branch,
    issues: [], summary, arbitration, ...(sameAi ? { same_ai: sameAi } : {}), ...evidence, ...bound,
  };
}

/** HU-5497: records Solomon's ruling on the review under dispute, by its hash, and says which findings still block. */
async function recordRuling({ projectDir, dispute, parsed, all, disputed, findingId, position, solomon, hostAgent, sameAi }) {
  const { verdict, hash, read } = dispute;
  const arbitration = {
    position, ruling: parsed.ruling, reasoning: parsed.reasoning || "", solomon,
    ...(sameAi ? { same_ai: sameAi } : {}),
    ...(parsed.approach ? { approach: parsed.approach } : {}),
    ...(parsed.recommendation ? { recommendation: parsed.recommendation } : {}),
    ...(findingId ? { findingId } : {}),
    originalVerdict: { reviewer: verdict.reviewer, issues: verdict.issues, unanchored: verdict.unanchored },
  };
  const opens = parsed.ruling === "approve" && read && !GATE_REVIEWERS.has(verdict.reviewer);
  const remaining = opens ? all.filter((issue) => !disputed.includes(issue)) : all;
  const record = await saveVerdictAt(projectDir, hash, rulingRecord({ verdict, arbitration, remaining, solomon, hostAgent, opens, sameAi }));
  return {
    ruling: parsed.ruling, reasoning: arbitration.reasoning, approach: parsed.approach, recommendation: parsed.recommendation, solomon, record,
    ...(sameAi ? { same_ai: sameAi } : {}),
    remaining: remaining.map((issue) => issue.id),
  };
}

/**
 * HU-5722: the loop stops on a card with a signed notebook: Solomon, the coder and the reviewer report instead of a ruling.
 * The reports restart the loop (an arbitration on its last rejection) and keep it rejected: no gate opens.
 */
async function stopLoopWithReports({ projectDir, dispute, contract, loop, position, solomon: picked, config, sameAi: pickedMark, backups, logger, createAgentFn }) {
  const { verdict, hash, shown } = dispute;
  const { reports, file, switched } = await writeLoopReports({ contract, loop, position, shown, hash, solomon: picked, backups, config, logger, projectDir, createAgentFn });
  const [solomon, sameAi] = switched ? [switched.provider, switched.sameAi ?? null] : [picked, pickedMark];
  const reasoning = `The loop stopped: Solomon, the coder and the reviewer wrote their reports (${file}).`;
  const record = await saveVerdictAt(projectDir, hash, { ...verdict, arbitration: { position, ruling: "reject", reasoning, solomon, ...(sameAi ? { same_ai: sameAi } : {}), reports: file } });
  return { ruling: "reject", reasoning, solomon, record, reports, reportsFile: file };
}

export async function runSolomonArbitration({
  diff, position, config, logger, projectDir, findingId = null, card = null, ruleOnRedTests = false,
  hostAgent = detectHostAgent(),
  createAgentFn = createAgent,
  detectAgents = detectAvailableAgents,
}) {
  if (!position || !position.trim()) {
    throw new Error("kj solomon requires --position \"<why you disagree with the reviewer>\"");
  }
  const { loop } = await loopOfBranch(projectDir);
  const dispute = await disputeOf(projectDir, diff, loop);
  if (!dispute) {
    throw new Error("nothing to arbitrate — there is no rejected verdict for the current diff (run `kj review --staged` first)");
  }
  refuseFindingAtGate(findingId, loop);
  const { verdict, hash } = dispute;
  const { all, disputed } = disputedFindings(verdict, findingId);
  // ABSOLUTE RULE: security findings and deterministic gates are never overridable. HU-6366: a ruling on red tests overrides none (recordRuling).
  const redTests = ruleOnRedTests && verdict.reviewer === "diff-tests";
  const binding = redTests ? null : bindingReason(verdict, disputed);
  if (binding) {
    const arbitration = { position, ruling: "reject", reasoning: binding, solomon: null };
    const record = await saveVerdictAt(projectDir, hash, { ...verdict, arbitration });
    return { ruling: "reject", reasoning: binding, solomon: null, record };
  }
  // HU-5497: the earlier rounds are context only, and none of the loop's reviewers arbitrates. HU-5501: the disputed review aside, not every review of its diff.
  const earlier = loop.filter((r) => reviewId(r) !== reviewId(verdict));
  // HU-6163 (codex on #6178): each on the model its verdict says it reviewed with, never the coder's on its CLI.
  const reviewers = reviewSides(config, [verdict, ...loop]);
  if (redTests) reviewers.push(coderSide(config, config?.roles?.coder?.provider ?? "unknown")); // HU-6366: a side of it, as in arbitrateTestDispute
  const { solomon, runConfig, sameAi: standInMark, backups } = await pickArbiter({ config, hostAgent, reviewers, detectAgents, logger });
  const contract = loop.length >= SOLOMON_AFTER_REJECTIONS ? loopContract({ projectDir, card, logger }) : null;
  if (contract) {
    const sameAi = standInMark ?? singleAgentMark({ config, solomon, hostAgent, reviewers });
    return stopLoopWithReports({ projectDir, dispute, contract, loop, position, solomon, config: runConfig, sameAi, backups, logger, createAgentFn });
  }
  if (!dispute.read) {
    logger?.warn?.("kj solomon: the loop's last rejected review kept no diff (recorded before kj kept them): Solomon rules on its findings, and an approval keeps its rejection");
  }
  const criteria = await cardCriteria(projectDir, card);
  const prompt = solomonPrompt({ verdict, disputed, findingId, earlier, criteria, position, shown: dispute.shown, redTests });
  logger?.info?.(`kj solomon: brain=${hostAgent || "?"} vs reviewer=${verdict.reviewer} → arbiter=${solomon}`);
  const answer = await askSolomon({ solomon, runConfig, sameAi: standInMark, backups, prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewers, detectAgents });
  return recordRuling({ projectDir, dispute, parsed: answer.parsed, all, disputed, findingId, position, solomon: answer.solomon, hostAgent, sameAi: answer.sameAi ?? singleAgentMark({ config, solomon: answer.solomon, hostAgent, reviewers }) });
}

/** A project file's text for the model, probed name by name from the project's real root so nothing out of it is touched: `{ gone }` when a name on its way is missing or a file now (ENOTDIR), else `{ text }`, null for a folder or a path out by its names or across a link (wherever it points). */
function projectFile(projectDir, path) {
  if (path.split(/[/\\]/).includes("..")) return { text: null }; // refused as written: resolve() would collapse it past a link or a missing folder onto another file
  const root = realpathSync(projectDir), rel = relative(root, resolve(root, path)), names = rel.split(sep);
  if (!rel || names[0] === ".." || isAbsolute(rel)) return { text: null };
  for (let i = 1; ; i++) {
    let stat;
    try { stat = lstatSync(join(root, ...names.slice(0, i))); } catch (err) { if (err.code === "ENOENT" || err.code === "ENOTDIR") { return { gone: true }; } throw err; }
    if (stat.isSymbolicLink() || i === names.length) return { text: stat.isFile() ? projectFileReader(root)(rel) : null };
  }
}

/**
 * HU-5923: the tester's files under the coder's dispute, from the contract kj recorded: never a path the coder named outside
 * it. They go to the model, so one that is now a link (even to a file of the project) or leads out of the project throws.
 * So does a card with no recorded test: Solomon never rules on a test he was not shown.
 */
function disputedTests(projectDir, card, target) {
  const files = (readContract(projectDir, card.huId)?.files ?? []).map((f) => f.path);
  if (files.length === 0) throw new Error(`no tester contract with a test file for ${card.huId}: Solomon was not asked; run kj test --card ${card.huId} first`);
  return (files.includes(target) ? [target] : files).map((path) => {
    const { text = null } = projectFile(projectDir, path);
    if (text === null) throw new Error(`${path} is not a regular file inside the project: Solomon was not asked; restore the tester's test`);
    return `### ${path}\n${text}`;
  }).join("\n\n");
}

const TEST_RULING_FORMAT = [
  'Return only one JSON object: {"ruling":"approve"|"reject"|"human","reasoning":string,"recommendation":string}.',
  '"approve" = the coder is right: the tester must fix the test. "reject" = the tester is right: the coder must make the test pass.', HUMAN_RULING,
].join(" ");

/**
 * HU-5923 (ADR 0090): the coder disputes a tester's test, at any round. Solomon rules between the coder and the tester
 * (never the coder's agent); nothing is recorded on a verdict: the card's cycle keeps the ruling as its event.
 */
export async function arbitrateTestDispute({ config, logger, projectDir, card, dispute, hostAgent = detectHostAgent(), createAgentFn = createAgent, detectAgents = detectAvailableAgents }) {
  const coder = dispute.by ?? config?.roles?.coder?.provider ?? "unknown";
  const sides = [coderSide(config, coder, dispute.model)]; // HU-6163 (codex on #6178): on the model the coder ran, never the reviewer's on its CLI
  const { solomon, runConfig, sameAi: standInMark, backups } = await pickArbiter({ config, hostAgent, reviewers: sides, detectAgents, logger });
  const criteria = await cardCriteria(projectDir, card);
  const prompt = [
    "You are Solomon, the neutral arbiter between two AIs in a coding workflow.",
    `The coder (${coder}) DISPUTES a test the tester wrote; the coder never edits a test, so you rule between the coder and the tester.`,
    TEST_RULING_FORMAT,
    ...(criteria ? ["", "## The card's acceptance criteria and tests", criteria] : []),
    "", "## The coder's position", dispute.position,
    "", "## The tester's tests under dispute", disputedTests(projectDir, card, dispute.target),
  ].join("\n");
  logger?.info?.(`kj solomon: coder=${coder} vs tester → arbiter=${solomon}`);
  return disputeRuling("test", { solomon, runConfig, sameAi: standInMark, backups, prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewers: sides, detectAgents });
}

/** A dispute between two sides settles as approve, reject or human; an arbiter that repeats the host or a side says so: the backup's own mark, else the single-agent one. */
async function disputeRuling(kind, opts) {
  const answer = await askSolomon(opts);
  const { parsed, solomon: arbiter } = answer;
  if (parsed.ruling === "new_approach") throw new Error(`solomon ${arbiter} ruled new_approach on a ${kind} dispute: only approve, reject or human settle it`);
  const sameAi = answer.sameAi ?? singleAgentMark({ config: opts.config, solomon: arbiter, hostAgent: opts.hostAgent, reviewers: opts.reviewers });
  return { ruling: parsed.ruling, reasoning: parsed.reasoning ?? "", recommendation: parsed.recommendation, solomon: arbiter, ...(sameAi ? { same_ai: sameAi } : {}) };
}

const THREAD_RULING_FORMAT = [
  'Return only one JSON object: {"ruling":"approve"|"reject"|"human","reasoning":string,"recommendation":string}.',
  '"approve" = the side is right: your reasoning answers the comment. "reject" = the comment stands: the side must deal with it.', HUMAN_RULING,
].join(" ");

/** HU-6393: neither side can fix it, which says nothing of whether it is right: he rules on the comment itself. */
const REFUSED_RULING_FORMAT = [
  'Return only one JSON object: {"ruling":"approve"|"reject"|"human","reasoning":string,"recommendation":string}.',
  '"approve" = the comment does not hold: your reasoning answers it, and kj resolves the thread. "reject" = the comment holds, even if neither side can fix it: a person takes it.', HUMAN_RULING,
].join(" ");

/** How the prompt opens and names the position: a side's dispute, or (HU-6393) both sides' reasons. */
const threadCase = (refusedByBoth) => (refusedByBoth
  ? { lead: "Both sides, the tester and the coder, said that they CANNOT FIX a review comment on the pull request within what each may touch: rule whether the comment holds.", format: REFUSED_RULING_FORMAT, heading: "Why each side cannot fix it", what: "the sides' reasons" }
  : { lead: "A review comment on the pull request is DISPUTED by the side it was handed to: rule between them.", format: THREAD_RULING_FORMAT, heading: "The side's position", what: "the disputing side's position" });

/** The thread's file as it is now: Solomon never rules on code he is not shown; a gone file, a link or a path out of the project is said, never read. */
function threadFile(projectDir, path) {
  if (typeof path !== "string" || !path) return "(the thread names no file)";
  const { gone, text } = projectFile(projectDir, path);
  return text ?? `(the file ${gone ? "no longer exists in the project" : "was not read: it is not a regular file inside the project"})`;
}

const commentData = (thread) => [...["path", "line", "author"].map((key) => `${key}: ${printable(JSON.stringify(thread[key] ?? null))}`), "", thread.body ?? ""].join("\n");

/**
 * HU-5937 (ADR 0090): the side a review thread of the pull request was handed to disputes it. Solomon rules between the comment and the side's position, shown the file
 * as it is now. What others wrote is data, between markers: the comment, after its file, line and author as JSON with every control character escaped (a file name may hold a newline).
 * HU-6351: `reviewerPosition` is the reviewer's last reason to keep the comment after the rounds of disagreement, shown as data too.
 * HU-6393: with `refusedByBoth`, `position` holds why neither side can fix it, and he rules whether the comment holds; `sizes` is commitSizeNote's text, for a thread about the size of the commits, shown as data too.
 */
export async function arbitrateThreadDispute({ config, logger, projectDir, thread, position, reviewerPosition = null, refusedByBoth = false, sizes = null, hostAgent = detectHostAgent(), createAgentFn = createAgent, detectAgents = detectAvailableAgents }) {
  // HU-6163 (codex on #6178): each side on its own role's model: an agy reviewer on Gemini and an agy coder on Claude are two sides.
  const reviewers = ["reviewer", "coder"].filter((role) => config?.roles?.[role]?.provider).map((role) => ({ provider: config.roles[role].provider, role }));
  const pick = await pickArbiter({ config, hostAgent, reviewers, detectAgents, logger });
  const { lead, format, heading, what } = threadCase(refusedByBoth);
  const prompt = [
    "You are Solomon, the neutral arbiter between two AIs in a coding workflow.",
    lead,
    format,
    "", dataBlock("The review comment", "thread", commentData(thread), "the comment's file, line and author as GitHub gives them, then the comment, all written by others"),
    "", dataBlock(heading, "position", String(position ?? ""), what),
    ...(reviewerPosition ? ["", dataBlock("The reviewer's position", "reviewer-position", String(reviewerPosition), "why the reviewer says that the comment still stands")] : []),
    ...(sizes ? ["", commitSizeBlock(sizes)] : []),
    "", dataBlock("The commented file as it is now", "file", threadFile(projectDir, thread.path), "the file the comment is on"),
  ].join("\n");
  return disputeRuling("thread", { ...pick, prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewers, detectAgents });
}
