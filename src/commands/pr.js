// HU-5937 (ADR 0090): kj pr --card <id> opens the card's pull request itself, or brings an open one up to date. The base
// comes fresh, a commit that lost its verdict is reviewed again, the pr-writer role writes the text, and the verdicts are
// published. It merges nothing and never forces a push; a failure before the push leaves the remote as it was.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { runCommand } from "../utils/process.js";
import { assertStep } from "../hu/step-gate.js";
import { findBoardHu } from "../hu/board-lookup.js";
import { readBoardConfig, repoFromRemote } from "../hu/board-config.js";
import { pinGhIdentity } from "../hu/gh-identity.js";
import { ghRun, readPrState } from "../hu/next-command.js";
import { askResult, branchPullRequest } from "../hu/branch-pr.js";
import { resolveCardContext } from "../prompts/card-context.js";
import { baseBranchFrom } from "../config/base-branch.js";
import { resolveRunIdentity } from "../git/run-identity.js";
import { assertBranchReady, bringBase, pushReviewedBranch, uncoveredCommits } from "../git/pr-branch.js";
import { PR_WRITER_ROLE, writePrText } from "../hu/pr-writer.js";
import { readOnlyRoleRunner } from "../brain/read-only-role.js";
import { commitConventionOf, commitConventionPhrase } from "../gates/summary.js";
import { scanText } from "../privacy/scan.js";
import { publishPrReview } from "../review/publish-pr.js";
import { handOvers, settleThreads } from "../review/pr-threads.js";
import { openThreads } from "../review/review-threads.js";
import { readCardEvents } from "../hu/card-events.js";
import { onlyTestsAlreadyMet } from "../hu/card-flow.js";
import { readContract } from "../test/contract.js";
import { cyclePr } from "../hu/card-cycle-pr.js";
import { arbitrateThreadDispute } from "../review/solomon-arbitration.js";
import { askCrossReviewer } from "../review/one-shot-review.js";
import { coderRuns } from "../hu/coder-runs.js";
import { resolveRole } from "../config/role-resolver.js";
import { reviewerModelForTier } from "../utils/model-selector.js";
import { createLogger } from "../utils/logger.js";
import { commitSizeNote } from "../review/commit-size-note.js";
import { rangeVerdict } from "../review/retry-findings.js";

const KJ_BIN = fileURLToPath(new URL("../../bin/kj.js", import.meta.url));
// Where GitHub reads a pull request template from, in its own order.
const TEMPLATES = ["PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"].flatMap((name) => [`.github/${name}`, name, `docs/${name}`]);
const MOVED = { none: "up to date, nothing moved", rebase: "rebased onto the fresh base", merge: "fresh base merged in (the branch was already pushed)" };
const HOST = "github.com"; // where the pull request is opened: the host kj pins the gh account for (gh-identity.js)
const HEAD_READS = 10, HEAD_PAUSE_MS = 3000; // about 30 s for GitHub to name the commit just pushed
const HOSTED =/^[a-z][\w+.-]*:\/\/|^[^/:]+:/i; // a remote that names a host: scheme://, or scp-like [user@]host:path

const fail = (message) => { throw new Error(`kj pr: ${message}`); };
const outputOf = (res) => (res.stderr || res.stdout || "").trim();
const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** Runs fn and names the step in what it throws: the operator reads where the command stopped. */
async function atStep(step, fn) {
  try { return await fn(); } catch (err) {
    throw new Error(err.message.startsWith("kj pr:") ? err.message : `kj pr: ${step}: ${err.message}`, { cause: err });
  }
}

async function ok(run, cmd, args, cwd) {
  const res = await run(cmd, args, { cwd });
  if (res.exitCode !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} failed: ${outputOf(res)}`);
  return (res.stdout || "").trim();
}

/** The one repo origin fetches from and every push goes to (owner/name) as gh names it, never gh's default (upstream in a fork clone): a github.com
 * remote goes as github.com/owner/name (gh reads no ssh alias), one on another host is refused, one naming no host is gh's to judge. */
async function originRepo(projectDir, run) {
  const remote = await run("git", ["-C", projectDir, "remote", "get-url", "origin"]);
  if (remote.exitCode !== 0) fail("the clone has no origin remote: add it before the pull request");
  const url = remote.stdout.trim();
  const named = repoFromRemote(url);
  const pushes = lines(await atStep("origin", () => ok(run, "git", ["-C", projectDir, "remote", "get-url", "--push", "--all", "origin"])));
  if (pushes.some((push) => push !== url && (!named || repoFromRemote(push)?.toLowerCase() !== named.toLowerCase()))) fail("origin fetches from one repository and pushes to another (git remote -v), and kj judges the branch against the base it fetches: point both at the repository the pull request opens on; the branch is as it was");
  if (!named && HOSTED.test(url)) fail(`origin is not a ${HOST} remote, the host kj opens the pull request on`);
  pinGhIdentity({ projectDir });
  const res = await run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner", "--", named ? `${HOST}/${named}` : url], { cwd: projectDir });
  const repo = (res.stdout ?? "").trim();
  if (res.exitCode !== 0 || !/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`origin is not a repository gh serves: ${outputOf(res)}`);
  return repo;
}

/** run, each gh call pinned to origin's repo by gh's own GH_HOST and GH_REPO: gh api takes no --repo, gh pr view none without a number. */
const pinnedGh = (pin, run) => (cmd, args, opts = {}) => run(cmd, args, cmd === "gh" ? { ...opts, env: { ...opts.env, ...pin } } : opts);

/** The card's step: legal from committed; from pr_open it goes on, to bring the open pull request up to date. */
async function prStep({ projectDir, cardId, base, config, readPr }) {
  const gate = await assertStep({ projectDir, cardId, step: "pr", base, config, readPr });
  if (!gate.legal && gate.state !== "pr_open") throw new Error(gate.reason);
  if (gate.warning) console.warn(`⚠ ${cardId}: ${gate.warning}`);
  return gate.state;
}

/** `Closes #<n>` when the shared board is this same GitHub repo; else the card's id as its board names it. */
async function cardReference(projectDir, card, hu, repo) {
  const board = await readBoardConfig(projectDir);
  const same = board.backend === "github" && board.repo.toLowerCase() === repo.toLowerCase();
  return same && Number.isInteger(hu?.number) ? `Closes #${hu.number}` : card.huId;
}

/**
 * Each commit that lost its approved verdict, reviewed again by kj review in its own process; one rejected alone with commits on top (its fixes)
 * is reviewed with them up to the tip, the range approvedVerdictOf reads for it. A rejection stops before the push and names the coder's retry.
 */
async function reviewUncovered({ projectDir, base, cardId, review, run }) {
  const tip = await ok(run, "git", ["-C", projectDir, "rev-parse", "HEAD"]);
  for (const { sha, header } of await uncoveredCommits({ projectDir, base, tip })) {
    const alone = `${sha}^..${sha}`;
    const fixed = sha !== tip && (await rangeVerdict({ projectDir, range: alone, run })).verdict?.verdict === "rejected";
    const range = fixed ? `${sha}^..${tip}` : alone;
    const res = await review({ projectDir, range, base });
    const judged = fixed ? ` with the commits on top of it up to ${tip.slice(0, 7)}` : "";
    if (!res?.ok) fail(`review: commit ${sha.slice(0, 7)} (${header})${judged} was rejected and nothing was pushed: the coder fixes it (kj code --card ${cardId} --retry --range ${range}, which reads that rejection) in a commit on top, never an amend`);
  }
}

/** kj review --range in its own process, against the pull request's base (HU-6379); its output goes to stderr, so --json stays one document. */
const reviewRange = async ({ projectDir, range, base }) => {
  const res = spawnSync(process.execPath, [KJ_BIN, "review", "--range", range, "--base", base], { cwd: projectDir, stdio: ["ignore", 2, 2] });
  return { ok: res.status === 0, exitCode: res.status ?? 1 };
};

const readTemplate = (projectDir) => {
  const found = TEMPLATES.map((rel) => join(projectDir, rel)).find((file) => existsSync(file));
  return found ? readFileSync(found, "utf8").trim() : "";
};

/** The commits of origin/<base>..HEAD that are no merges, oldest first, header and body. */
async function branchCommits(projectDir, upstream, run) {
  const log = await ok(run, "git", ["-C", projectDir, "log", "--no-merges", "--reverse", "--format=%s%x1f%b%x1e", `${upstream}..HEAD`]);
  return log.split("\x1e").map((row) => row.trim()).filter(Boolean)
    .map((row) => row.split("\x1f")).map(([header, body = ""]) => ({ header: header.trim(), body: body.trim() }));
}

const ALREADY_MET = "The code already did what this card asks for: this pull request adds the tests that prove it.";

async function writeText({ projectDir, base, card, reference, config, runRole, run }) {
  const upstream = `refs/remotes/origin/${base}`;
  const convention = commitConventionOf({ config, projectDir });
  const met = onlyTestsAlreadyMet(projectDir, readContract(projectDir, card.huId), base); // HU-6237
  return writePrText({
    line: met ? ALREADY_MET : "",
    card: { id: card.huId, title: card.title ?? "", criteria: lines(card.acceptanceTests?.[0]?.content ?? "") },
    commits: await branchCommits(projectDir, upstream, run),
    stat: await ok(run, "git", ["-C", projectDir, "diff", "--stat", `${upstream}...HEAD`]),
    template: readTemplate(projectDir),
    convention, reference, runRole: runRole ?? readOnlyRoleRunner(config, PR_WRITER_ROLE),
    note: `Write the title in ${commitConventionPhrase(convention)}, and the whole text in English.${met ? ` The code already did what the card asks for and the delivery is only its tests: say so, with this line: "${ALREADY_MET}"` : ""}`,
    scan: (text) => scanText(text).filter((hit) => hit.severity === "block"),
  });
}

const prOfUrl = (text) => {
  const url = lines(text).map((line) => /^https:\/\/\S+\/pull\/(\d+)$/.exec(line)).find(Boolean);
  if (!url) throw new Error(`gh pr create returned no pull request address: ${text}`);
  return { number: Number(url[1]), url: url[0] };
};

/** gh pr create with the body in a temporary file, removed after whatever gh does. */
async function createPr({ projectDir, base, branch, text, draft, run }) {
  const dir = mkdtempSync(join(tmpdir(), "kj-pr-"));
  try {
    const file = join(dir, "PR_BODY.md");
    writeFileSync(file, text.body);
    const args = ["pr", "create", "--base", base, "--head", branch, "--title", text.title, "--body-file", file, ...(draft ? ["--draft"] : [])];
    return prOfUrl(await ok(run, "gh", args, projectDir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The open pull request, read before the branch moves: kj brings it up to date on its own base and refuses a --base naming another. */
async function openPr(gh, projectDir, asked) {
  const pr = await branchPullRequest({ projectDir, fields: ["number", "url", "baseRefName", "author"], ask: askResult(gh, projectDir) });
  if (!pr) fail("gh found no pull request opened from the current branch");
  if (typeof pr.baseRefName !== "string" || !pr.baseRefName) fail(`gh named no base branch for the open pull request #${pr.number}`);
  if (asked && asked !== pr.baseRefName) fail(`the open pull request #${pr.number} targets ${pr.baseRefName}, not --base ${asked}: kj never retargets a pull request, and the branch is as it was; leave --base out to bring it up to date on ${pr.baseRefName}`);
  return pr;
}

/** HU-5937: after a push GitHub names the old head for some seconds; nothing is published or settled until it names the pushed one. */
async function awaitHead({ gh, projectDir, pr, sha, wait }) {
  let named = "";
  for (let read = 1; read <= HEAD_READS; read += 1) {
    named = JSON.parse(await ok(gh, "gh", ["pr", "view", String(pr.number), "--json", "headRefOid"], projectDir)).headRefOid ?? "";
    if (named === sha) return;
    if (read < HEAD_READS) await wait(HEAD_PAUSE_MS);
  }
  fail(`GitHub still names ${named.slice(0, 7) || "no commit"} as the head of pull request #${pr.number}, not ${sha.slice(0, 7)} that kj pushed, so nothing was published: run kj pr again and it goes on from there`);
}

/** HU-6351: the reviewer kj review picks for the card (its tier's model when none is pinned, never the AI kj code ran), asked about its threads; a failure comes back as the answer, and the threads stay open. */
async function askThreadReviewer({ config, projectDir, card, prompt }) {
  const { provider, model: pinned } = resolveRole(config, "reviewer");
  const model = pinned ? null : reviewerModelForTier({ provider, tier: card.tier, byTier: config?.reviewer_model_by_tier });
  const reviewConfig = model ? { ...config, roles: { ...config.roles, reviewer: { ...config.roles?.reviewer, provider, model } } } : config;
  try {
    return { ok: true, output: await askCrossReviewer({ prompt, config: reviewConfig, projectDir, coders: coderRuns(projectDir, card.huId), logger: createLogger("warn") }) }; // only warnings, on stderr: --json stays one document
  } catch (err) { return { ok: false, error: err.message }; }
}

/** HU-5937: the open pull request's review threads, answered and resolved once their side dealt with them; in the card's cycle, with the open ones never handed over (`fresh`). */
async function tendThreads({ projectDir, card, open, config, deps, gh, cycle }) {
  const readPr = async () => ({ baseRefName: open.baseRefName, headRefOid: await ok(gh, "git", ["-C", projectDir, "rev-parse", "HEAD"]) }); // the head kj just pushed
  const sizesFor = (thread) => commitSizeNote({ projectDir, config, threads: [thread], readPr }); // HU-6393
  const askSolomon = deps.askSolomon ?? (async (asked) => arbitrateThreadDispute({ config, projectDir, ...asked, sizes: await sizesFor(asked.thread) }));
  const askReviewer = deps.askReviewer ?? (({ prompt }) => askThreadReviewer({ config, projectDir, card, prompt }));
  const settled = await atStep("threads", () => settleThreads({ projectDir, cardId: card.huId, pr: open.number, author: open.author?.login, run: gh, askSolomon, askReviewer }));
  const handed = handOvers(readCardEvents(projectDir, card.huId));
  const all = await atStep("threads", () => openThreads({ projectDir, pr: open.number, author: open.author?.login, run: gh, outdated: true }));
  const fresh = all.filter((thread) => !handed.has(thread.id));
  if (cycle) return { ...settled, fresh };
  return fresh.length > 0 ? { ...settled, notHandedOver: fresh.length } : settled; // without --cycle nothing is handed over, only counted
}

const unhanded = (threads, card) => (threads.notHandedOver ? `, ${threads.notHandedOver} not handed over yet: kj pr --card ${card} --cycle hands them over` : "");
const threadLines = (threads, card) => (threads ? [`review threads: ${threads.answered} answered, ${threads.resolved} resolved, ${threads.open.length} open${unhanded(threads, card)}`, ...threads.open.map((t) => `  open ${t.id} (${t.side}): ${t.why} ${t.url ?? ""}`.trimEnd())] : []);

function report(flags, value) {
  const { role, agent, model } = value.writtenBy ?? {};
  const wrote = value.writtenBy ? `text written by the ${role} (${[agent, model].filter(Boolean).join(" ")})` : "title and body left as they are";
  const published = value.published ? "verdicts published" : "verdicts already published";
  console.log(flags.json ? JSON.stringify(value) : [value.url, `base: ${MOVED[value.moved]}`, wrote, published, ...threadLines(value.threads, flags.card)].join("\n"));
  return value;
}

/** kj pr --card <ref> [--base <branch>] [--draft] [--json] [--cycle]; with --cycle (HU-5937) it writes its hop and hands the open review threads over. */
export async function prCommand({ config, flags = {}, deps = {} }) {
  if (!flags.card) fail("--card <id> is required");
  if (flags.cycle) return cyclePr({ config, flags, deps, run: () => openOrUpdate({ config, flags, deps }) });
  return (await openOrUpdate({ config, flags, deps })).value;
}

async function openOrUpdate({ config, flags, deps }) {
  const projectDir = config?.projectDir || process.cwd();
  const run = deps.run ?? runCommand;
  let hu = null;
  const card = await resolveCardContext({ projectDir, ref: flags.card, deps: { getHu: async (dir, id) => (hu = await findBoardHu(dir, id)) } });
  const repo = await originRepo(projectDir, run);
  const pin = { GH_HOST: HOST, GH_REPO: `${HOST}/${repo}` };
  const gh = pinnedGh(pin, run);
  const asked = flags.base ?? baseBranchFrom({ config, projectDir });
  const step = await prStep({ projectDir, cardId: card.huId, base: asked, config, readPr: (dir) => readPrState(dir, ghRun(dir, pin)) });
  const open = step === "pr_open" ? await atStep("pr view", () => openPr(gh, projectDir, flags.base)) : null;
  const base = open ? open.baseRefName : asked;
  const { branch } = await assertBranchReady({ projectDir, base });
  const identity = resolveRunIdentity({ projectDir });
  if (!identity) fail("no git identity resolves for this clone: declare it with kj identity set");
  const { moved } = await atStep("base", () => bringBase({ projectDir, base, identity }));
  await atStep("review", () => reviewUncovered({ projectDir, base, cardId: card.huId, review: deps.review ?? reviewRange, run }));
  const text = open ? null : await atStep("text", async () => writeText({ projectDir, base, card, reference: await cardReference(projectDir, card, hu, repo), config, runRole: deps.runRole, run }));
  const { pushed, uncovered } = await atStep("push", () => pushReviewedBranch({ projectDir, branch, base, convention: commitConventionOf({ config, projectDir }) }));
  if (!pushed) fail(`push: nothing was pushed, commits without an approved verdict: ${uncovered.map((c) => c.sha.slice(0, 7)).join(", ")}`);
  const pr = open ?? await atStep("pr create", () => createPr({ projectDir, base, branch, text, draft: flags.draft, run: gh }));
  const sha = await atStep("push", () => ok(run, "git", ["-C", projectDir, "rev-parse", "HEAD"]));
  await atStep("pr view", () => awaitHead({ gh, projectDir, pr, sha, wait: deps.wait ?? sleep }));
  const { published } = await atStep("publish", () => publishPrReview({ projectDir, pr: pr.number, config, run: gh }));
  const tended = open ?? (flags.cycle ? await atStep("pr view", () => openPr(gh, projectDir, base)) : null); // HU-5937: a pull request just created is read again in the cycle, its author with it
  const threads = tended ? { threads: await tendThreads({ projectDir, card, open: tended, config, deps, gh, cycle: flags.cycle }) } : {};
  return { value: report(flags, { number: pr.number, url: pr.url, moved, created: !open, published, writtenBy: text?.writtenBy ?? null, ...threads }), pin };
}
