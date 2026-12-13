// HU-5657: what kj sends to SonarCloud besides the project key: the organization and the branch it analyses,
// and the check that its token is accepted. SonarCloud is an external server: kj never starts it nor logs into it.
import { runCommand } from "../utils/process.js";
import { serverAddress } from "./config-resolver.js";
import { requiredSonarcloudKey, sonarcloudTokenFilePath } from "./sonarcloud.js";
import { sonarGet } from "./http.js";

/** The one fix for a missing or rejected SonarCloud token. Never names the token itself. */
export const sonarcloudTokenFix = () =>
  `create one on sonarcloud.io (My Account > Security) and export KJ_SONARCLOUD_TOKEN, or keep it in ${sonarcloudTokenFilePath()}`;

const BRANCH_REF_PREFIX = "refs/heads/";

/**
 * The current branch, always named: SonarCloud files an analysis under its main branch only when that is the name,
 * so kj's own base branch, which may not be SonarCloud's main branch, never decides it. Read from the full ref HEAD
 * points to: git's short forms answer heads/<name> when a tag shares the branch's name.
 */
async function analysedBranch(cwd) {
  const res = await runCommand("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd });
  const ref = String(res.stdout || "").trim();
  if (res.exitCode !== 0 || !ref.startsWith(BRANCH_REF_PREFIX)) {
    throw new Error("kj cannot tell the current branch (detached HEAD or not a git repo), so it would analyse over SonarCloud's main branch; check out a branch first.");
  }
  return ref.slice(BRANCH_REF_PREFIX.length);
}

/** @returns {Promise<{organization: string, branch: string}>} */
export async function sonarcloudScope(config, cwd = config?.projectDir || process.cwd()) {
  const organization = requiredSonarcloudKey(config.sonarcloud.organization, "sonarcloud.organization");
  return { organization, branch: await analysedBranch(cwd) };
}

/** The query string that scopes a SonarCloud read to the organization and the branch just analysed. */
export async function sonarcloudQuery(config) {
  const { organization, branch } = await sonarcloudScope(config);
  return `&organization=${encodeURIComponent(organization)}&branch=${encodeURIComponent(branch)}`;
}

const answerOf = (code) => (code ? `HTTP ${code}` : "no response");

/**
 * The ready probe: /api/authentication/validate with the SonarCloud token.
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
export async function checkSonarcloudToken(host, token) {
  if (!token) return { ok: false, reason: `No SonarCloud token for ${serverAddress(host)}: ${sonarcloudTokenFix()}` };
  const res = await sonarGet(`${host}/api/authentication/validate`, token, 10_000).catch(() => null);
  const code = res?.status ?? 0;
  if (code !== 200 && code !== 401 && code !== 403) {
    return { ok: false, reason: `SonarCloud at ${serverAddress(host)} does not answer (${answerOf(code)}). Fix: check the network and sonarcloud.host` };
  }
  if (code === 200 && isValid(res.body)) return { ok: true };
  return { ok: false, reason: `SonarCloud at ${serverAddress(host)} rejected the token: ${sonarcloudTokenFix()}` };
}

const isValid = (body) => {
  try { return JSON.parse(body).valid === true; } catch { return false; }
};
