// HU-5722: when a card's review loop stops (the 3rd rejection) on a card with a signed pair notebook, Solomon, the
// coder and the reviewer each write a brief report: the way forward that follows from the contract, and any departure.
import fs from "node:fs/promises";
import path from "node:path";
import { createAgent } from "../agents/index.js";
import { traceActivity } from "../agents/activity.js";
import { resolveRole } from "../config/role-resolver.js";
import { orderedChain, withRoleModel } from "../brain/role-fallback-chain.js";
import { notebookContractSection } from "../test/notebook-contract.js";
import { agentAnswerText } from "./parser.js";
import { backupMayRun, callLimits, whyGone } from "../agents/call-limits.js";
import { backupConfig } from "./solomon-backups.js";

const REPORTS_DIR = path.join(".karajan", "reviews", "reports");

const DEPARTURES = [
  "Name any departure from the contract: a settled point raised again, a weakened test, the plan ignored.",
  "Say \"none\" when there is no departure.",
].join(" ");

const FORMAT = "Keep it brief, in plain text, under these headings: \"Way forward:\" (what follows from the contract) and \"Departures:\".";

const ROLE_BRIEFS = {
  solomon: ["You are Solomon, the neutral arbiter. The review loop of this card stopped after three rejections.", "Report the causes of the loop, under the heading \"Causes:\"."],
  coder: ["You are the coder of this card. The review loop of this card stopped after three rejections.", "Report your point of view on why it stopped."],
  reviewer: ["You are the reviewer of this card. The review loop of this card stopped after three rejections.", "Report your point of view on why it stopped."],
};

const quietLogger = (logger) => ({ info: (m) => logger?.info?.(m), warn: (m) => logger?.warn?.(m) });

/** The signed contract section (fenced, as data) of the branch's card, or null: no signed notebook, today's path. */
export function loopContract({ projectDir, card, logger }) {
  if (!card?.huId) return null;
  return notebookContractSection({ projectDir, card: { huId: card.huId, tier: card.tier ?? undefined }, logger: quietLogger(logger) });
}

const roundOf = (record) => ({ reviewer: record.reviewer, issues: record.issues ?? [], unverified: record.unanchored ?? [] });

function reportPrompt(role, { contract, loop, position, shown }) {
  return [
    ...ROLE_BRIEFS[role], FORMAT, DEPARTURES,
    "", contract,
    "", "## The rejected rounds of the review loop, oldest first", JSON.stringify(loop.map(roundOf), null, 2),
    "", "## Brain's position", position,
    "", "## The diff the reviewer rejected", shown,
  ].join("\n");
}

async function askOnce({ role, provider, prompt, config, logger, projectDir, createAgentFn }) {
  const agent = traceActivity(createAgentFn(provider, config, logger), { name: provider, role, projectDir, logger, config });
  logger?.info?.(`kj solomon: asking ${role} ${provider} for its report`);
  return agent.reviewTask({ prompt, role, ...callLimits(config) });
}

/** HU-6350: a report whose agent reaches a limit goes to the next of its role's `backups`, as a ruling does. */
async function askReport({ role, provider: first, config: firstConfig, backups, ...call }) {
  let [provider, config, switched] = [first, firstConfig, null];
  let result = await askOnce({ ...call, role, provider, config });
  while (!result?.ok && backupMayRun(result)) {
    const backup = backups?.next().value;
    if (!backup) break;
    call.logger?.warn?.(`⚠ ${role} ${provider} ${whyGone(result)} → its configured backup ${backup.provider} reports in this command`);
    [provider, config, switched] = [backup.provider, backup.config ?? backupConfig(firstConfig, backup), backup];
    result = await askOnce({ ...call, role, provider, config });
  }
  const text = result?.ok ? String(agentAnswerText(result.output) ?? "").trim() : "";
  if (!text) throw new Error(`the ${role} report failed: ${provider} ${result?.ok ? "answered nothing" : `failed: ${String(result?.error || "no output").slice(0, 400)}`}`);
  return { role, provider, text, switched };
}

/** The panel's coder or reviewer as kj notebook resolves it (resolveRole), run with that role's model, and its declared backups; none resolved is no report, loudly. */
function panelMember(config, role) {
  const { provider, model } = resolveRole(config, role);
  if (!provider) throw new Error(`the loop-stop reports need the ${role} of the panel: set roles.${role}.provider in your kj config`);
  const runOn = (link) => ({ provider: link.provider, config: withRoleModel(config, role, link.provider, link.model) });
  const { ordered } = orderedChain(config.roles?.[role]?.fallback, () => null);
  return { ...runOn({ provider, model }), backups: ordered.map(({ link }) => runOn(link)).values() };
}

/** Who writes each report: Solomon is the arbiter kj picked, run as kj solomon runs it; the coder and the reviewer are the panel's. */
const reportPanel = (config, solomon) => ({ solomon: { provider: solomon, config }, coder: panelMember(config, "coder"), reviewer: panelMember(config, "reviewer") });

/** Keeps the reports where the review history lives, so they outlast the notebook; returns the file's relative path. */
async function keepReports({ projectDir, hash, reports }) {
  await fs.mkdir(path.join(projectDir, REPORTS_DIR), { recursive: true });
  const file = path.join(REPORTS_DIR, `${new Date().toISOString().replaceAll(":", "-")}-${hash.slice(0, 12)}.md`);
  const body = reports.map((r) => `## ${r.role} (${r.provider})\n\n${r.text}\n`).join("\n");
  await fs.writeFile(path.join(projectDir, file), body, { flag: "wx" });
  return file;
}

/**
 * The three reports of a stopped loop, kept in .karajan/reviews/reports. Throws, naming the failing agent, when one fails:
 * nothing is kept then and the loop stays open.
 * @returns {Promise<{reports: Array<{role: string, provider: string, text: string}>, file: string}>}
 */
export async function writeLoopReports({ contract, loop, position, shown, hash, solomon, backups, config, logger, projectDir, createAgentFn = createAgent }) {
  const panel = reportPanel(config, solomon);
  panel.solomon.backups = backups;
  const context = { contract, loop, position, shown };
  const reports = await Promise.all(["solomon", "coder", "reviewer"].map((role) => askReport({
    role, ...panel[role], prompt: reportPrompt(role, context), logger, projectDir, createAgentFn,
  })));
  const [{ switched }] = reports;
  const kept = reports.map(({ role, provider, text }) => ({ role, provider, text }));
  return { reports: kept, switched, file: await keepReports({ projectDir, hash, reports: kept }) };
}
