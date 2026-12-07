/**
 * Solomon arbitration (AB-E, KJC-TSK-0651) — when the brain (host agent)
 * disagrees with the reviewer's verdict, a THIRD AI arbitrates and its
 * ruling is recorded in the verdict store, tied to the exact diff.
 *
 * Hard rules:
 *  - brain ≠ reviewer ≠ solomon. Two-agent machines get an actionable
 *    error — self-arbitration would void the whole point.
 *  - Security issues from the reviewer are NEVER overridable (inherited
 *    from the pipeline's Solomon): the arbiter is not even consulted.
 *  - An approve ruling writes an approved verdict (`solomon:<agent>`) for
 *    the same diff hash, so the pre-commit gate opens structurally; a
 *    reject keeps it closed. Both record the full conflict for audit.
 */
import { createAgent } from "../agents/index.js";
import { traceActivity } from "../agents/activity.js";
import { parseMaybeJsonString, agentAnswerText } from "./parser.js";
import { detectAvailableAgents, detectHostAgent } from "../utils/agent-detect.js";
import { diffHash, loadVerdict, saveVerdict } from "./verdict-store.js";
import { summarizeGeneratedFiles } from "./prompt-diff.js";

// KJC-BUG-0526 (#3632): rce only as a whole word (not source/force), plus the phrase spelled out.
const SECURITY_PATTERN = /injection|xss|csrf|secret|credential|password|token leak|auth(entication|orization)?|crypt|session|sanitiz|traversal|\brce\b|remote code execution/i;

// The category decides when the finding carries one (part of the reviewer's
// JSON schema since AB-E): "security" is security, any other non-empty
// category is not, whatever its text says (KJC-BUG-0561). Only a finding with
// no category (missing, null or blank: verdicts recorded before the schema
// carried categories) falls back to the free-text pattern, fail-closed.
// KJC-BUG-0476 (#3137): returns why the issue counts as security, or null.
function securityReason(issue) {
  const category = typeof issue.category === "string" ? issue.category.trim().toLowerCase() : "";
  if (category === "security") return "category security";
  if (category) return null;
  const match = SECURITY_PATTERN.exec(`${issue.id || ""} ${issue.description || ""}`);
  return match ? `matches "${match[0]}"` : null;
}

const describeSecurityIssue = (issue) =>
  `${issue.id || "?"} (${securityReason(issue)}): ${String(issue.description || "").slice(0, 160)}`;

export async function pickThirdParty({ config, hostAgent, reviewerAgent, detectAgents = detectAvailableAgents }) {
  const excluded = new Set([hostAgent, reviewerAgent]);
  const configured = config?.roles?.solomon?.provider;
  const agents = await detectAgents();
  const candidates = agents.filter((a) => a.available && !excluded.has(a.name)).map((a) => a.name);
  if (configured && candidates.includes(configured)) return configured;
  return candidates[0] || null;
}

/** KJC-TSK-1379 (#3207): with findingId only that finding is disputed; the rest keep blocking. */
function disputedFindings(verdict, findingId) {
  const all = verdict.issues || [];
  const disputed = findingId ? all.filter((issue) => issue.id === findingId) : all;
  if (findingId && disputed.length === 0) {
    throw new Error(`no finding "${findingId}" in the rejected verdict; its findings are: ${all.map((i) => i.id).join(", ") || "none"}`);
  }
  return { all, disputed };
}

/** ABSOLUTE RULE: security findings are never overridable. The refusal, recorded, or null without any. */
async function refuseSecurity({ projectDir, diff, verdict, disputed, position }) {
  const securityIssues = disputed.filter((issue) => securityReason(issue));
  if (securityIssues.length === 0) return null;
  const named = securityIssues.map(describeSecurityIssue).join("; ");
  const record = await saveVerdict(projectDir, diff, {
    ...verdict,
    arbitration: { position, ruling: "reject", reasoning: `security issues from the reviewer are never overridable: ${named}`, solomon: null },
  });
  return { ruling: "reject", reasoning: `security issues are never overridable, fix them: ${named}`, solomon: null, record };
}

/** The arbiter is neither the brain nor the reviewer: without a third AI, no arbitration. */
async function pickArbiter({ config, hostAgent, reviewerAgent, detectAgents }) {
  const solomon = await pickThirdParty({ config, hostAgent, reviewerAgent, detectAgents });
  if (solomon) return solomon;
  throw new Error(
    `arbitration requires a third AI distinct from the brain (${hostAgent || "unknown"}) and the reviewer (${reviewerAgent}) — install a third agent CLI`
  );
}

function solomonPrompt({ disputed, findingId, position, diff }) {
  return [
    "You are Solomon, the neutral arbiter between two AIs in a coding workflow.",
    "The reviewer REJECTED a diff; the orchestrating brain DISAGREES. Decide who is right.",
    "Never approve to save time or effort — only if the reviewer's objections are genuinely wrong or immaterial for this diff.",
    'Return only one JSON object: {"ruling":"approve"|"reject","reasoning":string}. "approve" = the brain is right, the diff may ship as-is. "reject" = the reviewer is right, the brain must fix the issues.',
    ...(findingId ? ["Rule on this one finding only: the reviewer's other findings are not in dispute."] : []),
    "", "## Reviewer's blocking issues",
    JSON.stringify(disputed, null, 2),
    "", "## Brain's position", position,
    // KJC-BUG-0347: generated files summarized; the ruling still binds to the full diff.
    "", "## The diff under dispute", summarizeGeneratedFiles(diff),
  ].join("\n");
}

function parseRuling(result, solomon) {
  const parsed = parseMaybeJsonString(agentAnswerText(result.output));
  if (!parsed || !["approve", "reject"].includes(parsed.ruling)) {
    throw new Error(`solomon ${solomon} returned no parseable ruling`);
  }
  return parsed;
}

/**
 * KJC-BUG-0121 layer 3: a binary on PATH is not an OPERATIONAL arbiter (dead account tier, auth, trust).
 * Fail with the way out, not just the wreckage: name the other agents that could arbitrate instead.
 */
async function arbiterFailure({ solomon, result, hostAgent, reviewerAgent, detectAgents }) {
  const others = (await detectAgents())
    .filter((a) => a.available && a.name !== solomon && a.name !== hostAgent && a.name !== reviewerAgent)
    .map((a) => a.name);
  const hint = others.length > 0
    ? `If ${solomon} is not operational on this machine (account tier, auth, workspace trust), set roles.solomon.provider in your kj config to another agent: ${others.join(", ")}.`
    : `No other agent CLI on this machine can arbitrate (needs one distinct from brain "${hostAgent}" and reviewer "${reviewerAgent}") — install a third agent CLI or fix ${solomon}.`;
  return new Error(`solomon ${solomon} failed: ${String(result?.error || "no output").slice(0, 400)}\n${hint}`);
}

async function askSolomon({ solomon, prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewerAgent, detectAgents }) {
  const agent = traceActivity(createAgentFn(solomon, config, logger), { name: solomon, role: "solomon", projectDir, logger, config });
  const result = await agent.reviewTask({ prompt, role: "solomon" });
  if (!result?.ok) throw await arbiterFailure({ solomon, result, hostAgent, reviewerAgent, detectAgents });
  return parseRuling(result, solomon);
}

/**
 * What a ruling leaves on the review under dispute: an approval with no finding left is an approved verdict,
 * which opens the gate for that diff; any other ruling keeps the rejection, with the arbitration on it.
 */
function rulingRecord({ verdict, arbitration, remaining, solomon, hostAgent }) {
  if (arbitration.ruling !== "approve") return { ...verdict, arbitration };
  if (remaining.length > 0) return { ...verdict, issues: remaining, arbitration };
  // KJC-BUG-0183: the arbiter judges the reviewer's objections, not the evidence bound to the diff (sonar, rag
  // blocks): computed for this exact hash, it travels with the overriding verdict, or `kj review --check` refuses it.
  const evidence = { ...(verdict.sonar ? { sonar: verdict.sonar } : {}), ...(verdict.rag ? { rag: verdict.rag } : {}) };
  const summary = `Arbitration overrode ${verdict.reviewer}'s rejection: ${arbitration.reasoning}`.trim();
  // HU-5492: the branch travels with the ruling, so it resets the branch's rejection count.
  return {
    verdict: "approved", reviewer: `solomon:${solomon}`, host: hostAgent || null, branch: verdict.branch,
    issues: [], summary, arbitration, ...evidence,
  };
}

/** Records Solomon's ruling on the review under dispute and says which findings still block. */
async function recordRuling({ projectDir, diff, verdict, parsed, all, disputed, findingId, position, solomon, hostAgent }) {
  const arbitration = {
    position, ruling: parsed.ruling, reasoning: parsed.reasoning || "", solomon,
    originalVerdict: { reviewer: verdict.reviewer, issues: verdict.issues },
    ...(findingId ? { findingId } : {}),
  };
  const remaining = parsed.ruling === "approve" ? all.filter((issue) => !disputed.includes(issue)) : all;
  const record = await saveVerdict(projectDir, diff, rulingRecord({ verdict, arbitration, remaining, solomon, hostAgent }));
  return { ruling: parsed.ruling, reasoning: arbitration.reasoning, solomon, record, remaining: remaining.map((issue) => issue.id) };
}

export async function runSolomonArbitration({
  diff, position, config, logger, projectDir, findingId = null,
  hostAgent = detectHostAgent(),
  createAgentFn = createAgent,
  detectAgents = detectAvailableAgents,
}) {
  if (!position || !position.trim()) {
    throw new Error("kj solomon requires --position \"<why you disagree with the reviewer>\"");
  }
  const verdict = await loadVerdict(projectDir, diffHash(diff));
  if (!verdict || verdict.verdict !== "rejected") {
    throw new Error("nothing to arbitrate — there is no rejected verdict for the current diff (run `kj review --staged` first)");
  }

  const { all, disputed } = disputedFindings(verdict, findingId);
  const refusal = await refuseSecurity({ projectDir, diff, verdict, disputed, position });
  if (refusal) return refusal;
  const reviewerAgent = verdict.reviewer;
  const solomon = await pickArbiter({ config, hostAgent, reviewerAgent, detectAgents });
  const prompt = solomonPrompt({ disputed, findingId, position, diff });
  logger?.info?.(`kj solomon: brain=${hostAgent || "?"} vs reviewer=${reviewerAgent} → arbiter=${solomon}`);
  const parsed = await askSolomon({ solomon, prompt, config, logger, projectDir, createAgentFn, hostAgent, reviewerAgent, detectAgents });
  return recordRuling({ projectDir, diff, verdict, parsed, all, disputed, findingId, position, solomon, hostAgent });
}
