/**
 * Issue reporting core (AB-F, KJC-TSK-0655) — the self-healing loop: any
 * user's brain diagnoses a kj friction and reports it to the public repo,
 * so field feedback reaches the maintainer's board without a human relay.
 *
 * A public issue is a privacy boundary. sanitize() strips home paths, this
 * machine's user and host names, emails, URL credentials, query strings
 * and fragments; the composer only includes what the brain explicitly passed (command,
 * error, description) plus kj/node/platform metadata. What sanitize() cannot
 * strip, issue-scan.js refuses (HU-5205).
 */
import os from "node:os";
import { escapeRegExp } from "../utils/escape-regexp.js";
export const REPO = "manufosela/karajan-code";

const GENERIC_NAMES = new Set(["root", "user", "localhost", "runner"]);

function osUsername() {
  // os.userInfo() throws when the uid has no user entry (containers): there is no name to hide.
  try { return os.userInfo().username; } catch { return ""; }
}

/** Whole-word redaction of this machine's user and host names (the host also by its first label). */
function redactLocalNames(text) {
  const host = os.hostname();
  const names = [osUsername(), host, host.split(".")[0]]
    .filter((name) => name.length >= 3 && !GENERIC_NAMES.has(name.toLowerCase()))
    .toSorted((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (names.length === 0) return text;
  // eslint-disable-next-line security/detect-non-literal-regexp
  const word = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${names.join("|")})(?![\p{L}\p{N}_])`, "giu");
  return text.replaceAll(word, "[redacted-name]");
}

export function sanitize(text) {
  const clean = String(text || "")
    // credentials in a URL, then the query string and the fragment of every URL
    .replaceAll(/\/\/[^\s/?#]+@/g, "//")
    .replaceAll(/(:\/\/[^\s?#]+)[?#][^\s"<>`]+/g, "$1")
    // file:// homes, and Windows ones: up to the next separator or home, else to the closing quote or line end
    .replaceAll(/file:\/{1,2}[^/\s]*\/*(?:[a-z](?::|%3A)\/+)?(?:home|Users)\/[^/\s]+/gi, "~")
    .replaceAll(/[a-z]:[\\/]+Users[\\/]+[^\\/\r\n]+?(?=[\\/]|[a-z]:[\\/]+Users[\\/])/gi, "~")
    .replaceAll(/[a-z]:[\\/]+Users[\\/]+[^\\/\r\n]+?(?=["`)]|'(?!\p{L})|$)/gimu, "~")
    // any /home/<user>/ or /Users/<user>/ prefix collapses to ~/
    .replaceAll(/\/(?:home|Users)\/[^/\s]+/g, "~")
    // emails never belong in a public issue
    .replaceAll(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[redacted-email]");
  return redactLocalNames(clean);
}

/** `clean` is sanitize for whatever is published; the scan before publishing also composes the raw text. */
export function composeIssue({ title, description = "", command = "", error = "", env = {}, clean = sanitize }) {
  const body = [
    clean(description),
    command ? `\n**Command:** \`${clean(command)}\`` : "",
    error ? `\n**Error:**\n\`\`\`\n${clean(error)}\n\`\`\`` : "",
    "\n**Environment:**",
    `- kj ${env.kjVersion || "unknown"}`,
    `- node ${env.nodeVersion || "unknown"}`,
    `- ${env.platform || "unknown"}`,
    "\n---",
    "_Reported via `kj report-issue` (home paths, user and host names, emails and URL credentials redacted; scanned for known secret shapes and the reporter's denylist)._",
  ].filter(Boolean).join("\n");
  return { title: clean(title), body };
}

const STOPWORDS = new Set(["the", "a", "an", "is", "are", "from", "with", "for", "and", "not", "kj", "karajan"]);

function meaningfulWords(title) {
  return title.toLowerCase().split(/[^a-z0-9-]+/)
    .filter((w) => w.length > 3 && !STOPWORDS.has(w));
}

/**
 * Look for open issues that share meaningful title words (≥2 overlaps, or
 * 1 when the title is short). Read-only public API — no auth needed. Any
 * failure degrades to [] : dedup must never block reporting.
 */
export async function findSimilarIssues(title, { fetchFn = globalThis.fetch } = {}) {
  try {
    const res = await fetchFn(`https://api.github.com/repos/${REPO}/issues?state=open&per_page=100`, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (!res.ok) return [];
    const issues = await res.json();
    const words = meaningfulWords(title);
    const needed = Math.min(2, Math.max(1, words.length));
    return issues.filter((issue) => {
      const theirs = new Set(meaningfulWords(issue.title || ""));
      const overlap = words.filter((w) => theirs.has(w)).length;
      return overlap >= needed;
    }).map(({ number, title: t, html_url }) => ({ number, title: t, html_url }));
  } catch {
    return [];
  }
}

/** Prefilled new-issue URL — publishing stays a human click by default. */
export function newIssueUrl({ title, body }) {
  const params = new URLSearchParams({ title, body });
  return `https://github.com/${REPO}/issues/new?${params.toString().replaceAll("+", "%20")}`;
}
