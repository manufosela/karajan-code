/**
 * HU-5197: a kj review is posted with the PR author's own account. The Codex GitHub App leaves its
 * own sticky comment, with an account neither the author nor an agent can post with. It is read
 * strictly: anything unexpected is "unreadable", never "reviewed".
 */
import { runCommand } from "../utils/process.js";

const LOGIN = "chatgpt-codex-connector";
const SUMMARY = "<!-- codex-pull-request-review-summary -->";
const STATE_MARK = "<!-- codex-review-state:";
const STATE = /^<!-- codex-pull-request-review-summary -->\r?\n<!-- codex-review-state:v1 (\{.*\}) -->\r?(?:\n|$)/;
const SHA = /^[0-9a-f]{40}$/;
const IN_PROGRESS = new Set(["in_progress", "pending", "queued", "running"]);
const QUERY = "query($owner: String!, $name: String!, $number: Int!, $endCursor: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { comments(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { author { __typename login } editor { __typename login } body } } } } }";
const JQ = ".data.repository.pullRequest.comments.nodes[]";

const isBot = (actor) => actor?.__typename === "Bot" && actor.login === LOGIN;
const unreadable = (why) => ({ state: "unreadable", why });

/** The code_review block of the bot's comment, or null when it is not the structure kj knows. */
function codeReviewOf(body) {
  const match = body.split(STATE_MARK).length === 2 ? STATE.exec(body) : null;
  try {
    return JSON.parse(match?.[1] ?? "null")?.code_review ?? null;
  } catch {
    return null;
  }
}

function judgeReview(review, head) {
  const { commit_sha: sha, has_unresolved_findings: unresolved, status } = review ?? {};
  if (sha === head && unresolved === true) return { state: "findings", why: "Codex reviewed it and found something: its open threads decide" };
  if (IN_PROGRESS.has(status)) return { state: "in-progress", why: "its review is still running" };
  if (status !== "completed" || typeof sha !== "string" || !SHA.test(sha) || typeof unresolved !== "boolean") return unreadable("its comment is not in the format kj reads");
  if (sha !== head) return { state: "other-commit", why: `its last review is of ${sha.slice(0, 7)}` };
  return { state: "reviewed", why: null };
}

/**
 * What the bot's last summary comment says of the PR head. Anyone with write access can edit a
 * comment, so one whose last editor is somebody else proves nothing.
 * @returns {{state: "reviewed"|"findings"|"other-commit"|"in-progress"|"absent"|"edited"|"unreadable", why: string|null}}
 */
export function judgeFootprint(comments, head) {
  const last = comments.findLast((c) => isBot(c?.author) && String(c.body).startsWith(SUMMARY));
  if (!last) return { state: "absent", why: "the Codex app has not commented on this PR" };
  if (last.editor !== null && !isBot(last.editor)) return { state: "edited", why: `its comment was edited by ${last.editor?.login ?? "someone unknown"}` };
  return judgeReview(codeReviewOf(last.body), head);
}

/** Every comment of the PR; throws when gh fails. */
export async function readComments({ projectDir, pr, run = runCommand }) {
  const res = await run("gh", ["api", "graphql", "--paginate", "-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${pr}`, "-f", `query=${QUERY}`, "--jq", JQ], { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(res.stderr || res.stdout || "gh failed");
  return (res.stdout || "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** judgeFootprint over the PR's comments; a gh that fails is unreadable, never an error. */
export async function readFootprint({ projectDir, pr, head, run = runCommand }) {
  try {
    return judgeFootprint(await readComments({ projectDir, pr, run }), head);
  } catch (err) {
    return unreadable(`its comment could not be read: ${err.message.replaceAll(/\s+/g, " ").trim()}`);
  }
}

/** The one line kj review --verify-pr prints about it. */
export const footprintLine = ({ ok, sha, why }) => (ok ? `✓ Codex reviewed ${sha} on GitHub` : `⚠ verdict by kj only, no Codex footprint on GitHub for ${sha} (${why})`);
