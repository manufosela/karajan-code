/**
 * KJC-TSK-1162 (TEAM-GH-A, ADR 0025): the shared HU Board on GitHub Issues.
 * Each HU is an issue of the repo: its number is the id (HU-<n>, unique by
 * construction, so two people never mint the same one), its state a
 * kj:<status> label, and who holds it the assignee. gh authenticates each
 * person; every call names the repo explicitly.
 */
import { execFile } from "node:child_process";
import { BoardOfflineError, BoardRejectedError, HuClaimedError, isOffline, isRefusal } from "./board-errors.js";
// The default gh runner: stdin closed, never rejects (a failure is an exitCode); callers inject their own.
export const runCommand = (cmd, args) => new Promise((resolve) => {
  const child = execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr: stderr || (err && typeof err.code !== "number" ? err.message : "") });
  });
  child.stdin.end();
});

export const HU_LABEL = "kj:hu";
export const STATUSES = ["pending", "running", "done", "failed", "skipped"];
const statusLabel = (s) => `kj:${s}`;
// HU-3533 (story-contract 1.1.0): a story's tier is a label, so a person changes it on the board.
export const TIERS = ["trivial", "standard", "deep"];
const TIER_PREFIX = "kj:tier:";
const tierLabel = (level) => `${TIER_PREFIX}${level}`;
const TIER_LINE = /^Tier: (\w+)(?: - (.+))?$/m;
// HU-6078: a card's task type is a "Type: <type>" line of the body; createHu writes only one of these,
// kj hu add --task-type's list (the core keeps its own copy, which a test compares).
export const TASK_TYPES = ["sw", "infra", "doc", "add-tests", "refactor"];
const TYPE_LINE = /^Type:(.*)$/m;

// HU-3333: the errors live in a neutral file; every current import keeps working from here.
export { BoardOfflineError, BoardRejectedError, HuClaimedError, isOffline, isRefusal };

// gh is not localized: these are the network failures it prints.
const OFFLINE = /dial tcp|no such host|could not resolve host|connection refused|i\/o timeout|network is unreachable|error connecting to/i;

export async function gh(run, args) {
  const res = await run("gh", args);
  if (res.exitCode === 0) return res.stdout ?? "";
  const why = (res.stderr || res.stdout || "").trim();
  const Kind = OFFLINE.test(why) ? BoardOfflineError : BoardRejectedError;
  throw new Kind(`gh ${args.slice(0, 2).join(" ")} failed: ${why}`);
}

// KJC-BUG-0393: a --json listing that matches nothing prints nothing at all, not "[]".
const listOf = (stdout) => (stdout.trim() === "" ? [] : JSON.parse(stdout));

async function ensureLabels(repo, run) {
  const existing = new Set(listOf(await gh(run, ["label", "list", "-R", repo, "--search", "kj:", "--json", "name", "--limit", "100"])).map((l) => l.name));
  for (const name of [HU_LABEL, ...STATUSES.map(statusLabel), ...TIERS.map(tierLabel)].filter((n) => !existing.has(n))) {
    await gh(run, ["label", "create", name, "-R", repo, "--color", "1f6feb", "--description", "Karajan HU Board"]);
  }
}

const section = (title, items) => (items.length ? [`## ${title}`, ...items.map((i) => `- ${i}`), ""] : []);
const CRITERIA_TITLE = "Acceptance criteria";
// HU-5935: the story above the criteria; its estimate and who wrote it below them.
const storyAbove = (story) => (story ? [`As ${story.as}, I want ${story.want}, so that ${story.so}`, ""] : []);
const storyBelow = (estimate, by) => [...(estimate ? [`Estimate: ${estimate}`] : []), ...(by ? [`Written by: ${by.role} (${by.agent}, ${by.model ?? "default model"})`] : []), ...(estimate || by ? [""] : [])];

/** Create the HU as an issue; returns its id, never one made up when GitHub did not answer. */
export async function createHu({ repo, title, acceptanceCriteria = [], tests = [], ref = null, tier = null, taskType = null, story = null, estimate = null, writtenBy = null, run = runCommand }) {
  if (tier && !TIERS.includes(tier.level)) throw new TypeError(`story tier ${JSON.stringify(tier.level)} must be one of ${TIERS.join(", ")}`);
  if (taskType && !TASK_TYPES.includes(taskType)) throw new TypeError(`task type ${JSON.stringify(taskType)} must be one of ${TASK_TYPES.join(", ")}`);
  await ensureLabels(repo, run);
  const because = tier?.reason ? " - " + tier.reason : "";
  const tierLines = tier ? [`Tier: ${tier.level}${because}`, ""] : [];
  const typeLines = taskType ? [`Type: ${taskType}`, ""] : [];
  const body = [...storyAbove(story), ...section(CRITERIA_TITLE, acceptanceCriteria), ...storyBelow(estimate, writtenBy), ...section("Tests", tests), ...(ref ? [`Ref: ${ref}`, ""] : []), ...tierLines, ...typeLines, "<!-- kj:hu -->"].join("\n");
  const wanted = [HU_LABEL, statusLabel("pending"), ...(tier ? [tierLabel(tier.level)] : [])];
  const url = (await gh(run, ["issue", "create", "-R", repo, "--title", title, "--body", body, ...wanted.flatMap((l) => ["--label", l])])).trim();
  const number = Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
  if (!Number.isInteger(number)) throw new BoardRejectedError(`gh issue create returned no issue URL: ${url}`);
  // KJC-BUG-0395 (HU-2408): GitHub answered the create and left the issue without its labels, so
  // the next move refused it as "not a kj HU". An HU the board does not recognise is not announced:
  // the labels are checked, put back once, and a second absence is said loud.
  const labelsOf = async () => new Set(JSON.parse(await gh(run, ["issue", "view", String(number), "-R", repo, "--json", "labels"])).labels.map((l) => l.name));
  let have = await labelsOf();
  if (wanted.some((l) => !have.has(l))) {
    await gh(run, ["issue", "edit", String(number), "-R", repo, ...wanted.filter((l) => !have.has(l)).flatMap((l) => ["--add-label", l])]);
    have = await labelsOf();
    const missing = wanted.filter((l) => !have.has(l));
    if (missing.length) throw new BoardRejectedError(`issue #${number} was created without ${missing.join(", ")} and gh could not add them: the board does not recognise it, add the labels by hand`);
  }
  return { short_id: `HU-${number}`, number, status: "pending", title };
}

/**
 * HU-4285 (#4166): an issue that already exists becomes a card, nothing is created: the kj:hu and
 * kj:pending labels plus the body marker createHu writes, the body kept as it was above it.
 * HU-5906: the --ac criteria join that body's own Acceptance criteria section (withCriteria).
 */
export async function adoptHu({ repo, number, acceptanceCriteria = [], run = runCommand }) {
  const raw = await gh(run, ["api", `repos/${repo}/issues/${number}`]).catch((err) => {
    if (/not found|404/i.test(err.message)) throw new BoardRejectedError(`issue #${number} does not exist in ${repo}`, { cause: err });
    throw err;
  });
  const issue = JSON.parse(raw);
  if (issue.pull_request) throw new BoardRejectedError(`#${number} is a pull request, not an issue: only issues become cards`);
  if (issue.state !== "open") throw new BoardRejectedError(`issue #${number} is closed: reopen it before adopting it`);
  if (issue.labels.some((l) => l.name === HU_LABEL)) throw new BoardRejectedError(`issue #${number} already is a card (HU-${number}): work it, do not adopt it again`);
  // HU-5906: a card needs at least one criterion the board reads, from the issue's body or from --ac; checked before any write.
  const merged = withCriteria(issue.body, acceptanceCriteria);
  if (bulletsOf(merged, CRITERIA_TITLE).length === 0) {
    throw new BoardRejectedError(`a card needs at least one acceptance criterion (issue #${number} has none): give it with --ac "<criterion>" (repeatable)`);
  }
  await ensureLabels(repo, run);
  const body = [merged, "", "<!-- kj:hu -->"].join("\n").trimStart();
  await gh(run, ["issue", "edit", String(number), "-R", repo, "--body", body, "--add-label", HU_LABEL, "--add-label", statusLabel("pending")]);
  // HU-6018: GitHub's label listing lags behind the edit, so the adopted issue is read directly.
  const after = JSON.parse(await gh(run, ["api", `repos/${repo}/issues/${number}`]));
  if (!after.labels.some((l) => l.name === HU_LABEL)) throw new BoardRejectedError(`issue #${number} was labelled but the board does not list it: check its labels by hand`);
  return toCard(after);
}

/** Every HU of the repo, with its status and who holds it. */
export async function listHus({ repo, run = runCommand }) {
  const issues = listOf(await gh(run, ["issue", "list", "-R", repo, "--label", HU_LABEL, "--state", "all", "--limit", "1000", "--json", "number,title,state,labels,assignees,body"]));
  return issues.map(toCard);
}

/** One issue as the card kj hu list shows for it. */
function toCard(i) {
  // KJC-BUG-0443: the tracker reference kj hu add --ref wrote in the body.
  const refOf = (body) => /^Ref: (\S.*)$/m.exec(body ?? "")?.[1].trim() ?? null;
  return {
    short_id: `HU-${i.number}`,
    number: i.number,
    title: i.title,
    status: statusOf(i),
    claimed_by: i.assignees[0]?.login ?? null,
    ref: refOf(i.body),
    tier: tierOf(i),
    task_type: typeLineOf(i.body),
    acceptance_criteria: bulletsOf(i.body, CRITERIA_TITLE),
    // HU-5531: the Tests section kj hu add --tests wrote, as the card's acceptance tests.
    acceptance_tests: bulletsOf(i.body, "Tests"),
  };
}

// HU-5419: the "- " bullets of a section createHu wrote (Acceptance criteria, Tests), up to its end.
function bulletsOf(body, title) {
  return sectionOf((body ?? "").split("\n"), title)?.bullets ?? [];
}

// The first "## <title>" section of the lines, up to its first line that is neither blank nor a "- "
// bullet: its bullets and the line of the last one (the heading's when it has none); null if absent.
function sectionOf(lines, title) {
  const heading = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (heading === -1) return null;
  const bullets = [];
  let last = heading;
  for (let i = heading + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === "") continue;
    if (!line.startsWith("- ")) break;
    bullets.push(line.slice(2).trim());
    last = i;
  }
  return { bullets, last };
}

// HU-5906: the body with the --ac criteria right after the bullets of its own Acceptance criteria
// section, or in a new one at its end: the board reads only the first, a second would go unread.
function withCriteria(body, criteria) {
  const kept = (body ?? "").trimEnd();
  const lines = kept.split("\n");
  const found = sectionOf(lines, CRITERIA_TITLE);
  if (!found) return [kept, "", ...section(CRITERIA_TITLE, criteria)].join("\n").trimEnd();
  return lines.toSpliced(found.last + 1, 0, ...criteria.map((c) => `- ${c}`)).join("\n");
}

// HU-3533: the label wins; the body's reason only holds while it speaks of the same level.
function tierOf(issue) {
  const found = issue.labels.map((l) => l.name).filter((n) => n.startsWith(TIER_PREFIX));
  if (found.length === 0) return null;
  const level = found[0].slice(TIER_PREFIX.length);
  if (found.length > 1 || !TIERS.includes(level)) throw new BoardRejectedError(`HU-${issue.number} has tier labels ${found.join(", ")}: leave exactly one ${TIER_PREFIX}<${TIERS.join("|")}>`);
  const line = TIER_LINE.exec(issue.body ?? "");
  return { level, reason: line?.[1] === level ? line[2]?.trim() ?? null : null };
}

// HU-6078: the body's "Type:" line as written, trimmed; null with no line or an empty one. The body is free
// text a person writes (an issue template's "Type: Bug"), so reading refuses no value: the core says one it
// does not know where it uses the type, and the board stays readable.
function typeLineOf(body) {
  return TYPE_LINE.exec(body ?? "")?.[1].trim() || null;
}

/** The one kj:<status> of an issue; none or several is a board someone broke by hand. */
function statusOf(issue) {
  const found = issue.labels.map((l) => l.name).filter((n) => STATUSES.some((s) => statusLabel(s) === n));
  if (found.length !== 1) throw new BoardRejectedError(`HU-${issue.number} has ${found.length} status labels (${found.join(", ") || "none"}): fix it to exactly one kj:<status>`);
  return found[0].slice(3);
}

async function view(repo, number, run) {
  const issue = JSON.parse(await gh(run, ["issue", "view", String(number), "-R", repo, "--json", "state,labels,assignees"]));
  // KJC-BUG-0392: only issues kj created as HUs are its to move; any other issue is left alone.
  if (!issue.labels.some((l) => l.name === HU_LABEL)) throw new BoardRejectedError(`issue #${number} is not a kj HU (no ${HU_LABEL} label): kj does not touch it`);
  return { ...issue, number, status: statusOf({ ...issue, number }), holders: issue.assignees.map((a) => a.login) };
}

/** Move the HU to `status`; done and skipped close the issue, anything else keeps it open. */
export async function setStatus({ repo, number, status, run = runCommand }) {
  if (!STATUSES.includes(status)) throw new Error(`invalid status "${status}": use ${STATUSES.join(", ")}`);
  const issue = await view(repo, number, run);
  // Every other status label goes, not only the one read: a concurrent move must not leave two.
  const others = STATUSES.filter((s) => s !== status).flatMap((s) => ["--remove-label", statusLabel(s)]);
  await gh(run, ["issue", "edit", String(number), "-R", repo, "--add-label", statusLabel(status), ...others]);
  const after = await view(repo, number, run);
  if (after.status !== status) throw new BoardRejectedError(`HU-${number} was moved to ${after.status} at the same time: check it before moving it again`);
  const closes = status === "done" || status === "skipped";
  if (closes && issue.state === "OPEN") await gh(run, ["issue", "close", String(number), "-R", repo]);
  if (!closes && issue.state === "CLOSED") await gh(run, ["issue", "reopen", String(number), "-R", repo]);
}

/** A running HU held by someone else is theirs: any move of it by `who` needs release. */
export async function assertNotHeld({ repo, number, who, run = runCommand }) {
  const issue = await view(repo, number, run);
  const others = issue.holders.filter((h) => h !== who);
  if (issue.status === "running" && others.length > 0) {
    throw new HuClaimedError(`HU-${number} is held by ${others.join(", ")}: taking it over is explicit (release)`);
  }
}

/** Reserve the HU for `who` (the assignee is the reservation); a running HU held by another needs release. */
export async function claim({ repo, number, who, release = false, run = runCommand }) {
  const issue = await view(repo, number, run);
  const others = issue.holders.filter((h) => h !== who);
  if (others.length > 0 && issue.status === "running" && !release) {
    throw new HuClaimedError(`HU-${number} is held by ${others.join(", ")}: taking it over is explicit (release)`);
  }
  const drop = others.flatMap((h) => ["--remove-assignee", h]);
  await gh(run, ["issue", "edit", String(number), "-R", repo, "--add-assignee", who, ...drop]);
  // Two people may claim at once and both see it free: read it back, and the same rule
  // on both sides (the first login in order keeps it; a release always keeps it) leaves one.
  const after = (await view(repo, number, run)).holders;
  const rivals = after.filter((h) => h !== who);
  if (rivals.length > 0) {
    if (!release && [who, ...rivals].sort((a, b) => Number(a > b) - Number(a < b))[0] !== who) {
      await gh(run, ["issue", "edit", String(number), "-R", repo, "--remove-assignee", who]);
      throw new HuClaimedError(`HU-${number} was claimed at the same time by ${rivals.join(", ")}, who keeps it`);
    }
    // The one who keeps it does not rely on the others backing off: it removes them.
    await gh(run, ["issue", "edit", String(number), "-R", repo, ...rivals.flatMap((h) => ["--remove-assignee", h])]);
  }
  // Every claim, release or not, ends with who as the only holder, or says it did not.
  const final = rivals.length > 0 ? (await view(repo, number, run)).holders : after;
  if (final.length !== 1 || final[0] !== who) {
    throw new HuClaimedError(`HU-${number} is held by ${final.join(", ") || "nobody"} after a concurrent claim: check it before working it`);
  }
  return { claimed_by: who };
}
