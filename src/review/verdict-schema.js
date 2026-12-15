/**
 * HU-4833 (KJC-TSK-1729, épica KJC-PCS-0113): the reviewer's verdict against the schema its
 * prompt promises (src/prompts/reviewer.js). A verdict that parses as JSON but breaks the shape
 * (a severity nobody defined, a line that is text) must not reach the coder or the commit gate.
 */
const SEVERITIES = ["critical", "high", "medium", "low"];
const CATEGORIES = ["security", "correctness", "performance", "style", "other"];
// kj solomon --finding <id> and kj code --retry address a finding by its id and pass on its fix.
const TEXT_FIELDS = ["id", "description", "suggested_fix"];
// HU-5708: with a signed notebook, each blocking finding says whether the diff breaks a contract item or the contract missed it.
export const CONTRACT_MARKS = ["inside", "outside"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";
// The same words whether require_schema checks the rest of the finding or not.
const contractProblems = (issue, at) => (CONTRACT_MARKS.includes(issue?.contract) ? [] : [`${at}.contract: must be one of ${CONTRACT_MARKS.join("|")} (the card has a signed contract)`]);

function issueProblems(issue, at, { contract = false } = {}) {
  if (!isObject(issue)) return [`${at}: must be an object`];
  const problems = TEXT_FIELDS.filter((field) => !isText(issue[field])).map((field) => `${at}.${field}: must be non-empty text`);
  if (!SEVERITIES.includes(issue.severity)) problems.push(`${at}.severity: must be one of ${SEVERITIES.join("|")}`);
  if (!CATEGORIES.includes(issue.category)) problems.push(`${at}.category: must be one of ${CATEGORIES.join("|")}`);
  if (issue.file != null && typeof issue.file !== "string") problems.push(`${at}.file: must be text or null`);
  if (issue.line != null && !(Number.isInteger(issue.line) && issue.line >= 0)) problems.push(`${at}.line: must be a non-negative integer or null`);
  if (contract) problems.push(...contractProblems(issue, at));
  return problems;
}

/**
 * HU-5708: what a signed contract asks of a verdict whatever require_schema says: its blocking issues in a list, each with its contract mark.
 * @param {{blocking_issues?: unknown}} verdict the parsed verdict
 * @returns {string[]}
 */
export function contractMarkProblems(verdict) {
  const issues = verdict?.blocking_issues ?? [];
  if (!Array.isArray(issues)) return ["blocking_issues: must be a list (the card has a signed contract)"];
  return issues.flatMap((issue, i) => contractProblems(issue, `blocking_issues[${i}]`));
}

/**
 * The ways a parsed verdict breaks its schema, each naming the field; empty when it keeps it.
 * @param {unknown} verdict
 * @param {{contract?: boolean}} [options] contract: each blocking issue must carry its contract mark
 * @returns {string[]}
 */
export function verdictSchemaProblems(verdict, options = {}) {
  if (!isObject(verdict)) return ["verdict: must be an object"];
  const problems = [];
  if (typeof verdict.approved !== "boolean") problems.push("approved: must be a boolean");
  if (Array.isArray(verdict.blocking_issues)) {
    verdict.blocking_issues.forEach((issue, i) => problems.push(...issueProblems(issue, `blocking_issues[${i}]`, options)));
  } else {
    problems.push("blocking_issues: must be a list");
  }
  return problems;
}
