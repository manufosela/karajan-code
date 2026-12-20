/**
 * KJC-TSK-0928 (M15-B): the method's CI checks become required on the base
 * branch, where no agent reaches. Branch protection needs admin rights, so kj
 * never applies it: it reads what is there and says the exact command.
 */
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { runCommand } from "../utils/process.js";
import { assertGhIdentity } from "../hu/gh-identity.js";
import { loadConfig } from "../config.js";

// Scheduled or advisory kj workflows: they never block a PR, so they are never required.
const NOT_REQUIRED = new Set(["kj-mutation.yml", "kj-steward.yml"]);

// KJC-BUG-0484: only a workflow that runs on a PR publishes its check there; requiring any other
// one (main-guard runs on the push to main) would block every PR.
const PR_EVENTS = new Set(["pull_request", "pull_request_target"]);
function triggers(on) {
  if (typeof on === "string") return [on];
  return Array.isArray(on) ? on : Object.keys(on ?? {});
}

/** The GitHub check name of each job: its `name:` when it has one, its id otherwise. */
function jobChecks(text) {
  const workflow = parseYaml(text);
  if (!triggers(workflow?.on).some((event) => PR_EVENTS.has(event))) return [];
  return Object.entries(workflow.jobs ?? {}).map(([id, job]) => (typeof job?.name === "string" ? job.name : id));
}

/** The checks kj harden's own workflows publish, from the files installed in the repo. */
export function requiredChecksFrom(projectDir) {
  const dir = path.join(projectDir, ".github", "workflows");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /^kj-.*\.ya?ml$/.test(f) && !NOT_REQUIRED.has(f))
    .toSorted()
    .flatMap((f) => jobChecks(fs.readFileSync(path.join(dir, f), "utf8")));
}

const ESCAPED_QUOTE = String.raw`'\''`;
const shellQuote = (value) => `'${String(value).replaceAll("'", ESCAPED_QUOTE)}'`;
const fieldArg = (field) => `-f ${shellQuote(field)}`;

// A base branch such as release/1.0 is one path segment of the REST endpoint.
const protectionPath = ({ owner, repo, branch }) => `repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}/protection`;

function protectCommand({ checks, strict, ...target }) {
  const contexts = checks.map((c) => fieldArg(`required_status_checks[contexts][]=${c}`)).join(" ");
  // KJC-BUG-0401: enforce_admins=true; an agent working with an admin's token would skip every check otherwise.
  return `gh api -X PUT ${protectionPath(target)} -F 'required_status_checks[strict]=${strict}' ${contexts} -F enforce_admins=true -F required_pull_request_reviews=null -F restrictions=null -F allow_force_pushes=false`;
}

function addCommand({ missing, ...target }) {
  const contexts = missing.map((c) => fieldArg(`contexts[]=${c}`)).join(" ");
  return `gh api -X POST ${protectionPath(target)}/required_status_checks/contexts ${contexts}`;
}

// HU-5911: turns on "up to date with the base" alone, keeping contexts, reviews and restrictions.
const strictCommand = (target) => `gh api -X PATCH ${protectionPath(target)}/required_status_checks -F strict=true`;

const settingsUrl = ({ owner, repo }) => `https://github.com/${owner}/${repo}/settings/branches`;
const rulesUrl = ({ owner, repo }) => `https://github.com/${owner}/${repo}/settings/rules`;

/**
 * KJC-BUG-0449 (#2787): every rule that applies to the branch, rulesets included.
 * [] when none applies (a 404 included); null when it cannot be read.
 */
async function branchRules({ owner, repo, branch }, run) {
  let res;
  try { res = await run("gh", ["api", `repos/${owner}/${repo}/rules/branches/${encodeURIComponent(branch)}`]); } catch { return null; }
  if (res.exitCode !== 0) return /404/.test(`${res.stderr}${res.stdout}`) ? [] : null;
  try {
    const rules = JSON.parse(res.stdout || "[]");
    return Array.isArray(rules) ? rules : null;
  } catch { return null; }
}

const rulesetChecks = (rules) => rules
  .filter((r) => r?.type === "required_status_checks")
  .flatMap((r) => (r.parameters?.required_status_checks ?? []).map((c) => c.context));

const rulesetStrict = (rules) => rules
  .some((r) => r?.type === "required_status_checks" && r.parameters?.strict_required_status_checks_policy === true);

/**
 * HU-4645: every check the base branch requires, classic protection and rulesets together.
 * An empty set when nothing protects it; null when either layer cannot be read.
 */
export async function requiredContexts({ owner, repo, branch, run = runCommand }) {
  const target = { owner, repo, branch };
  let res;
  try { res = await run("gh", ["api", protectionPath(target)]); } catch { return null; }
  const unprotected = res.exitCode !== 0 && /404|not protected/i.test(`${res.stderr}${res.stdout}`);
  if (res.exitCode !== 0 && !unprotected) return null;
  const rules = await branchRules(target, run);
  if (rules === null) return null;
  const classic = unprotected ? [] : (JSON.parse(res.stdout || "{}").required_status_checks?.contexts ?? []);
  return new Set([...classic, ...rulesetChecks(rules)]);
}

/** The GitHub check names a workflow publishes on a PR (HU-4645: what a required check binds). */
export const workflowChecks = (text) => jobChecks(text);

// HU-5911: a fix needed together with another one travels with it, so following the advice fixes both.
const withAlso = (advice, also) => (also ? { ...advice, also } : advice);

/**
 * HU-5911: what turns strict on when the base lacks it: the PATCH of the classic status checks, or
 * the ruleset's page when there are none to PATCH. null when strict is off or either layer has it.
 */
function strictFixFor({ statusChecks, rules, strict, target }) {
  if (!strict || statusChecks?.strict === true || rulesetStrict(rules ?? [])) return null;
  return statusChecks ? { command: strictCommand(target) } : { page: { status: "ruleset-not-strict", settings: rulesUrl(target) } };
}

/** No classic protection: the rulesets decide, and they are fixed in their own page, never with a PUT. */
function rulesetAdvice({ rules, checks, target, strict }) {
  if (rules === null) return { status: "unverified", reason: "the branch rules could not be read", settings: rulesUrl(target), missing: checks };
  if (rules.length === 0) return { status: "unprotected", command: protectCommand({ ...target, checks, strict }) };
  const required = new Set(rulesetChecks(rules));
  const missing = checks.filter((c) => !required.has(c));
  const fix = strictFixFor({ rules, strict, target });
  if (missing.length > 0) return withAlso({ status: "ruleset-missing", missing, settings: rulesUrl(target) }, fix?.page);
  return fix?.page ?? { status: "ok", via: "ruleset" };
}

/**
 * Classic protection is there: the additive commands for what it lacks (HU-5911: strict too),
 * joined so none is lost. Without classic status checks to PATCH, strict goes in the ruleset's
 * page, which travels with any command (`also`) so that neither hides the other.
 */
function classicAdvice({ protection, rules, checks, target, strict }) {
  const fromRules = rulesetChecks(rules ?? []);
  const statusChecks = protection.required_status_checks;
  const existing = new Set([...(statusChecks?.contexts ?? []), ...fromRules]);
  const missing = checks.filter((c) => !existing.has(c));
  // Unreadable rules: a ruleset may require what the classic layer lacks, so nothing is "missing" for sure.
  if (rules === null && missing.length > 0) return { status: "unverified", reason: "the branch rules could not be read", settings: rulesUrl(target), missing };
  const fix = strictFixFor({ statusChecks, rules, strict, target });
  // HU-5911: the page that turns status checks on turns strict on with them.
  if (!statusChecks && fromRules.length === 0) return { status: "no-checks", settings: settingsUrl(target), missing: checks, ...(fix ? { strict: true } : {}) };
  // KJC-BUG-0401: required checks an admin skips are not required for an agent holding an admin's token.
  const bindAdmins = protection.enforce_admins?.enabled === false ? `gh api -X POST ${protectionPath(target)}/enforce_admins` : null;
  const join = (...commands) => commands.filter(Boolean).join(" && ");
  if (missing.length > 0) return withAlso({ status: "missing", missing, command: join(addCommand({ ...target, missing }), bindAdmins, fix?.command) }, fix?.page);
  if (bindAdmins) return withAlso({ status: "admins-exempt", command: join(bindAdmins, fix?.command) }, fix?.page);
  if (fix?.command) return { status: "not-strict", command: fix.command };
  return fix?.page ?? { status: "ok" };
}

/**
 * What the base branch needs for the checks to be required, and how. A command
 * is given only when it cannot undo anything: the full PUT for a branch with no
 * protection at all, the additive contexts call otherwise. Protection without
 * status checks, or unreadable, gets the settings page: a PUT there would wipe
 * the reviews and restrictions already set. Never applies anything, never throws.
 * HU-5911: `strict` (default true) also requires a PR branch to be up to date with its base:
 * `also` carries the ruleset page that turns it on when another fix comes first, and a
 * `no-checks` advice says `strict: true` when its page has to turn it on too.
 * @returns {Promise<{status: "ok"|"missing"|"unprotected"|"no-checks"|"unverified"|"admins-exempt"|"ruleset-missing"|"not-strict"|"ruleset-not-strict", command?: string, settings?: string, missing?: string[], reason?: string, strict?: true, also?: {status: "ruleset-not-strict", settings: string}}>}
 */
export async function protectionAdvice({ owner, repo, branch, checks, strict = true, run = runCommand }) {
  const target = { owner, repo, branch };
  let res;
  try {
    res = await run("gh", ["api", protectionPath(target)]);
  } catch (err) {
    return { status: "unverified", reason: err.message, settings: settingsUrl(target), missing: checks };
  }
  if (res.exitCode !== 0) {
    if (/404|not protected/i.test(`${res.stderr}${res.stdout}`)) return rulesetAdvice({ rules: await branchRules(target, run), checks, target, strict });
    return { status: "unverified", reason: (res.stderr || res.stdout || "gh failed").trim(), settings: settingsUrl(target), missing: checks };
  }
  const protection = JSON.parse(res.stdout || "{}");
  return classicAdvice({ protection, rules: await branchRules(target, run), checks, target, strict });
}

// Owner and repo go into a command an admin copies: only the characters GitHub allows in them.
export const GITHUB_REMOTE = /github\.com[^:/]*[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/;

/**
 * HU-4645: the checks the clone's base branch requires, read as the account the clone declares.
 * undefined when the origin is not on GitHub (nothing to block); null when they cannot be read.
 */
export async function baseBranchRequiredChecks({ projectDir, branch, run = runCommand, identity = assertGhIdentity }) {
  const remote = await run("git", ["-C", projectDir, "remote", "get-url", "origin"]).catch(() => null);
  const match = remote?.exitCode === 0 ? GITHUB_REMOTE.exec(remote.stdout.trim()) : null;
  if (!match) return undefined;
  try {
    identity({ projectDir });
  } catch {
    return null;
  }
  return requiredContexts({ owner: match[1], repo: match[2], branch, run });
}

/** What the base branch lacks, ending where the admin's fix follows. */
function protectionWarning(advice, branch) {
  const list = advice.missing?.join(", ");
  // HU-5911: a protection without status checks turns strict on in the same page.
  const upToDate = advice.strict ? ' with "Require branches to be up to date before merging"' : "";
  return {
    unprotected: `${branch} is not protected: the method's checks do not stop a merge. An admin runs (kj never does):`,
    missing: `${branch} does not require ${advice.missing?.length} kj check(s) (${list}). An admin runs (kj never does):`,
    "no-checks": `${branch} is protected but requires no status checks. An admin enables "Require status checks"${upToDate} and adds ${list} in:`,
    unverified: `could not read the protection of ${branch} (${advice.reason}). An admin checks that ${list} are required in:`,
    "ruleset-missing": `${branch} is protected by a ruleset that does not require ${advice.missing?.length} kj check(s) (${list}). An admin adds them to the ruleset (no second protection layer) in:`,
    "admins-exempt": `${branch} requires the kj checks, but admins can merge without them, and an agent working with an admin's token would. An admin runs (kj never does):`,
    "not-strict": `${branch} requires the kj checks, but a PR branch behind ${branch} merges with a CI result computed against an old base. An admin runs (kj never does):`,
    "ruleset-not-strict": `${branch} is protected by a ruleset that does not require a PR branch to be up to date with ${branch}. An admin turns on "Require branches to be up to date before merging" in:`,
  }[advice.status];
}

/** kj harden's last step: on a GitHub remote, what the base branch needs and who runs it. */
export async function adviseBranchProtection({ projectDir, branch, logger, run = runCommand, identity = assertGhIdentity, load = loadConfig }) {
  const checks = requiredChecksFrom(projectDir);
  if (checks.length === 0) return null;
  const remote = await run("git", ["-C", projectDir, "remote", "get-url", "origin"]).catch(() => null);
  const match = remote?.exitCode === 0 ? GITHUB_REMOTE.exec(remote.stdout.trim()) : null;
  if (!match) return null;
  // HU-5911: the global and project layers decide; DEFAULTS make it true.
  const strict = (await load(projectDir)).config.harden.strict_status_checks;
  // KJC-BUG-0401: read the protection as the account the clone declares; another one gets a 404
  // and kj said "not protected" about a protected branch.
  let advice;
  try {
    identity({ projectDir });
    advice = await protectionAdvice({ owner: match[1], repo: match[2], branch, checks, strict, run });
  } catch (err) {
    advice = { status: "unverified", reason: err.message, settings: settingsUrl({ owner: match[1], repo: match[2] }), missing: checks };
  }
  if (advice.status === "ok") {
    logger.info?.(`  • branch protection: ${branch} requires the ${checks.length} kj check(s)`);
    return advice;
  }
  // HU-5911: a fix that travels with another one (`also`) is shown after it, never dropped.
  for (const part of [advice, advice.also].filter(Boolean)) {
    logger.warn?.(`  ⚠ branch protection: ${protectionWarning(part, branch)}`);
    logger.warn?.(`      ${part.command ?? part.settings}`);
  }
  return advice;
}
