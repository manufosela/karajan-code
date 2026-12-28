// HU-5937 (ADR 0090): the pr-writer role writes the title and the body of one pull request. kj checks them (its
// own rules, the card's reference and the privacy scan, injected) and sends every problem back once.
import { readFileSync } from "node:fs";
import { agentAnswerText } from "../review/parser.js";
import { extractFirstJson } from "../utils/json-extract.js";
import { AI_ATTRIBUTION, CONVENTIONAL_HEADER } from "../harden/hook-templates.js";
import { answerWithOneRetry, cardBlock, dataBlock, section } from "./role-answer.js";

export const PR_WRITER_ROLE = "pr-writer";
const PREFIX = "pull request:";
const MAX_TITLE = 100;
const KEYS = ["title", "body"];
const CONVENTIONAL = new RegExp(CONVENTIONAL_HEADER);
const ATTRIBUTION = new RegExp(AI_ATTRIBUTION, "i");
// Every Unicode line break (UTS #18 \R): LF, VT, FF, CR, NEL and the line and paragraph separators.
const LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;

// Read next to the module with a literal path: the SEA build inlines it, since the bundle carries no templates/.
export const PR_WRITER_INSTRUCTIONS = readFileSync(new URL("../../templates/roles/pr-writer.md", import.meta.url), "utf8").trim();

const commitText = ({ header, body }) => (body ? `${header}\n${body}` : header);

/** The role's prompt: its instructions, then only the sections that have content. */
export function prPrompt({ instructions = PR_WRITER_INSTRUCTIONS, card = null, commits = [], stat = "", template = "", convention = "", note = "" }) {
  return [
    instructions,
    cardBlock(card),
    section("Convention", convention),
    template ? dataBlock("The repo's pull request template", "template", template) : "",
    commits.length > 0 ? dataBlock("Commits", "commits", commits.map(commitText).join("\n\n")) : "",
    section("Diff stat", stat),
    section("Note", note),
  ].filter(Boolean).join("\n\n");
}

const fail = (message) => {
  throw new Error(`${PREFIX} ${message}`);
};

/** The role's answer, validated: throws "pull request: ..." naming what is wrong. */
export function readPrText(output) {
  const answer = extractFirstJson(agentAnswerText(output));
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) fail("the answer is not a JSON object");
  const extra = Object.keys(answer).filter((key) => !KEYS.includes(key));
  if (extra.length > 0) fail(`unexpected key ${extra.join(", ")}: only title and body are allowed`);
  const { title, body } = answer;
  if (typeof title !== "string" || title.trim() === "") fail("the title must be a non-empty string");
  if (LINE_BREAK.test(title)) fail("the title must be one line, without a line break");
  if (typeof body !== "string" || body.trim() === "") fail("the body must be a non-empty string");
  return { title, body };
}

// The scan names the kind of each hit, never the value it found.
const scanProblems = (hits) => hits.map(({ type }) => `the privacy scan found ${type}: remove it`);

function textProblems({ title, body }, { convention, scan }) {
  const problems = [];
  if (title.length > MAX_TITLE) problems.push(`the title is ${title.length} characters: ${MAX_TITLE} at most`);
  if (convention === "conventional" && !CONVENTIONAL.test(title)) {
    problems.push("the title is not a Conventional Commits header (type(scope): subject)");
  }
  if (ATTRIBUTION.test(`${title}\n${body}`)) problems.push("it carries an AI attribution (Co-Authored-By or generated-by line): remove it");
  return [...problems, ...scanProblems(scan(`${title}\n\n${body}`))];
}

const missesReference = (body, reference) => Boolean(reference) && !body.includes(reference);

/** What is wrong with a title and body under the convention (conventional | project | free); empty when nothing. */
export function prProblems(pr, { convention, reference, scan }) {
  const problems = textProblems(pr, { convention, scan });
  if (missesReference(pr.body, reference)) problems.push(`the body does not carry the card's reference "${reference}"`);
  return problems;
}

const withReference = (pr, reference) => ({ ...pr, body: `${pr.body.trimEnd()}\n\n${reference}` });

/**
 * The checked text; a missing reference alone kj adds as the body's last line, then checks the text that ships.
 * A problem the reference brings is no answer to correct (the role did not write it): it throws without the prefix.
 */
function checkedPr(pr, options) {
  const problems = prProblems(pr, options);
  if (problems.length === 0) return pr;
  if (problems.length > 1 || !missesReference(pr.body, options.reference)) return fail(problems.join("; "));
  const repaired = withReference(pr, options.reference);
  const left = prProblems(repaired, options);
  if (left.length > 0) throw new Error(`the card's reference fails the pull request checks: ${left.join("; ")}`);
  return repaired;
}

/** HU-6237: a line kj requires in the body, added as the last line when the role did not write it; the text that ships passes the same checks. */
function withLine(pr, line, options) {
  if (!line || pr.body.includes(line)) return pr;
  const added = { ...pr, body: `${pr.body.trimEnd()}\n\n${line}` };
  const left = prProblems(added, options);
  if (left.length > 0) throw new Error(`the line kj adds fails the pull request checks: ${left.join("; ")}`);
  return added;
}

/**
 * Runs the pr-writer role, and once more with every problem when its text does not pass.
 * runRole returns { output, provider, model }: writtenBy names the agent that wrote it, a backup included.
 * A second failing text throws; an agent that fails, or a card reference that fails the checks, throws at once.
 */
export async function writePrText({ card, commits = [], stat = "", template = "", convention, reference, note = "", runRole, scan, instructions, line = "" }) {
  const prompt = prPrompt({ instructions, card, commits, stat, template, convention, note });
  const attempt = async (text) => {
    const { output, provider = null, model = null } = await runRole({ role: PR_WRITER_ROLE, prompt: text });
    const pr = withLine(checkedPr(readPrText(output), { convention, reference, scan }), line, { convention, reference, scan });
    return { ...pr, writtenBy: { role: PR_WRITER_ROLE, agent: provider, model } };
  };
  return answerWithOneRetry(prompt, attempt, PREFIX);
}
