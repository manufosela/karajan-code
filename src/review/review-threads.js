// HU-4930 (KJC-TSK-1808, #4891): unresolved, not outdated review threads by anyone but the PR's author.
import { runCommand } from "../utils/process.js";

const QUERY = "query($owner: String!, $name: String!, $number: Int!, $endCursor: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { id isResolved isOutdated path line originalLine comments(first: 1) { nodes { databaseId author { login } body url } } } } } } }";
const JQ = ".data.repository.pullRequest.reviewThreads.nodes[] | {id, isResolved, isOutdated, path, line, originalLine, commentId: .comments.nodes[0].databaseId, author: .comments.nodes[0].author.login, body: .comments.nodes[0].body, url: .comments.nodes[0].url}";

/** A thread counts only when GitHub says, literally, that it is open and current (or `outdated` is asked for), and someone else opened it. */
function isOpenThreadByOther(thread, author, outdated) {
  return thread?.isResolved === false && (thread.isOutdated === false || (outdated && thread.isOutdated === true)) && thread.author !== author;
}

function threadProblem(thread) {
  const login = thread.author ?? "someone";
  const where = thread.line == null ? thread.path : `${thread.path}:${thread.line}`;
  return `${where} has an unresolved review thread by ${login}: resolve it on the PR`;
}

/**
 * HU-5937: the one reader of the PR's review threads: open, current and opened by someone other than `author`.
 * `id` is the thread's node id, `commentId` its first comment's databaseId. `outdated: true` keeps the outdated ones too, whose `line` is null:
 * `originalLine` is where the comment was written.
 * @param {{ projectDir: string, pr: number|string, author?: string, run?: Function, outdated?: boolean }} opts
 * @returns {Promise<Array<{ id: string, commentId: number, path: string, line: number|null, originalLine: number|null, author: string|null, body: string, url: string }>>}
 */
export async function openThreads({ projectDir, pr, author, run = runCommand, outdated = false }) {
  const args = ["api", "graphql", "--paginate", "-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${pr}`, "-f", `query=${QUERY}`, "--jq", JQ];
  const res = await run("gh", args, { cwd: projectDir });
  if (res.exitCode !== 0) throw new Error(`gh api graphql review threads failed: ${(res.stderr || res.stdout || "").trim()}`);
  return (res.stdout || "").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((thread) => isOpenThreadByOther(thread, author, outdated))
    .map(({ id, commentId, path, line, originalLine, author: login, body, url }) => ({ id, commentId, path, line, originalLine, author: login, body, url }));
}

/** @returns {Promise<string[]>} one problem per unresolved thread */
export async function unresolvedThreadProblems(opts) {
  return (await openThreads(opts)).map(threadProblem);
}
