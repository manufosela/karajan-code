/**
 * reviewer-fallback (KJC-TSK-0730) — running out of reviewer quota must
 * never leave the method without a third party, and must never be silent:
 * either an authenticated candidate takes over WITH a loud notice, or the
 * user gets a menu of candidates with their tier and the exact login
 * command. Born from the real codex weekly-quota outage of 2026-08-06.
 *
 * The registry is declarative. `install` is only present when the command
 * was VERIFIED (never invent package names); auth heuristics are cheap
 * local file checks — informative for the menu, while the actual failover
 * only sticks if the candidate answers.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkBinary } from "../utils/agent-detect.js";
import { agentAuthFiles } from "../utils/agent-home.js";
import { resolveRole } from "../config/role-resolver.js";
import { agentOwnError } from "../utils/rate-limit-detector.js";

/**
 * HU-4525: a --reviewer that replaces the panel's reviewer is said on every review, so a
 * substitution made for lack of quota does not stay by habit. Null when it is the panel's own.
 */
export function panelOverrideNotice({ fileConfig, flags }) {
  const panel = resolveRole(fileConfig, "reviewer").provider;
  if (!flags?.reviewer || !panel || flags.reviewer === panel) return null;
  return `⚠ --reviewer ${flags.reviewer} replaces the panel's reviewer (${panel}) in this review only. ` +
    `If it was for lack of quota, drop it: kj review falls back by itself when ${panel} has none, and tries ${panel} again the next time.`;
}

export const REVIEWER_CANDIDATES = [
  {
    name: "codex",
    tier: "suscripción ChatGPT (cuota semanal compartida entre modelos)",
    login: "codex → Sign in with ChatGPT",
    install: "npm i -g @openai/codex",
    authPaths: [".codex/auth.json"],
  },
  {
    name: "copilot",
    tier: "gratis (tier free de GitHub Copilot; más cuota con suscripción)",
    login: "copilot → autenticación GitHub",
    install: "npm i -g @github/copilot",
    authPaths: [".copilot/config.json"],
  },
  {
    name: "agy",
    tier: "suscripción Google AI Pro/Ultra (sucesor del gemini CLI, retirado 06-2026)",
    login: "agy → /login (cuenta Google)",
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    authPaths: [".gemini/antigravity-cli"],
  },
  {
    name: "kimi",
    tier: "gratis (Kimi Code, Moonshot K2.x)",
    login: "kimi login (device-code; si dice 'No model configured', repítelo)",
    install: null,
    authPaths: [".kimi-code/credentials"],
  },
  {
    name: "qwen",
    tier: "requiere plan o API key (el tier gratis hosted se retiró en 04-2026)",
    login: "qwen → OAuth o API key OpenAI-compatible",
    install: "npm i -g @qwen-code/qwen-code",
    authPaths: [".qwen/oauth_creds.json"],
  },
  {
    name: "aider",
    tier: "API keys propias (pago por token: OpenAI/Anthropic/OpenRouter…)",
    login: "exportar OPENAI_API_KEY / ANTHROPIC_API_KEY (o ~/.aider.conf.yml)",
    install: "pipx install aider-chat || pip3 install aider-chat",
    authPaths: [".aider.conf.yml"],
    authEnv: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"],
  },
  {
    name: "opencode",
    tier: "gratis con modelos locales (LiteLLM/Ollama) o API keys propias",
    login: "provider en ~/.config/opencode/opencode.json",
    install: null,
    authPaths: [".config/opencode/opencode.json"],
  },
];

const QUOTA_RE = /usage limit|quota|rate.?limit|credits? (?:exhausted|left: ?0)|credits? balance is too low|hit your .{0,20}limit/i;

// KJC-BUG-0451 (#2799): codex puts a `rate_limits` telemetry object in every JSON event;
// it says how much quota is LEFT, so it is no evidence that the quota ran out.
const RATE_LIMITS_TELEMETRY = /"rate_limits"\s*:\s*(?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|null)/g;

// KJC-BUG-0471 (#3064): a revoked or expired session. The fix is to sign in again, not to wait.
const AUTH_RE = /\b401\b|unauthori[sz]ed|refresh_token_(?:invalidated|expired|reused)|token (?:was |has been )?(?:revoked|expired)|(?:log|sign) (?:out and sign )?in again|not logged in/i;

// KJC-BUG-0587 (#4271): the account itself says it is out of quota. That statement wins over
// auth-looking lines elsewhere in the output (a 401 from a token refresh, for one).
const EXPLICIT_QUOTA_RE = /hit your .{0,20}limit|usage limit|out of credits|try again at [A-Z]/i;

/** True when the agent could not authenticate: the session, not the quota. */
export function isAuthFailure(text) {
  if (typeof text !== "string") return false;
  const clean = text.replace(RATE_LIMITS_TELEMETRY, "");
  return AUTH_RE.test(clean) && !EXPLICIT_QUOTA_RE.test(clean);
}

// HU-6023: a CLI's structured error (agy's AGY_ERROR) says quota by its status or HTTP code, whatever its message says.
const QUOTA_STATUSES = new Set(["RESOURCE_EXHAUSTED"]);

/** True when the answer's structured status or code is the provider's out-of-quota one (RESOURCE_EXHAUSTED, 429). */
export const hasQuotaStatus = (answer) => QUOTA_STATUSES.has(answer?.status) || String(answer?.code ?? "") === "429";

/** True when the agent error smells like exhausted quota, not a real failure. An auth failure never is. */
export function isQuotaExhausted(text) {
  return typeof text === "string" && !isAuthFailure(text) && QUOTA_RE.test(text.replace(RATE_LIMITS_TELEMETRY, ""));
}

// A line that held codex's telemetry and, without it, says neither quota nor authentication: it is no statement of the agent.
const isTelemetryLine = (line) => {
  const rest = line.replace(RATE_LIMITS_TELEMETRY, "");
  return rest !== line && !QUOTA_RE.test(rest) && !AUTH_RE.test(rest);
};

/**
 * HU-6307: the answer with its own error noted (`ownError`): agentOwnError over its error, without the prompt it echoed
 * and without codex's telemetry lines, which would push the real message out of the end. A success comes back as it is.
 */
export function withOwnError(answer, prompt = "") {
  if (answer?.ok || typeof answer?.error !== "string") return answer;
  const stderr = answer.error.split("\n").filter((line) => !isTelemetryLine(line)).join("\n");
  return { ...answer, ownError: agentOwnError({ stderr, input: prompt }) };
}

/** The error the quota and authentication checks read: the answer's own one when it has it, else the whole one. */
export const judgedError = (answer) => answer?.ownError ?? answer?.error;

// How to sign in again, per CLI; the rest fall back to the candidate's login hint.
const RELOGIN = { codex: "codex logout, then codex login" };

// The CLI could not reach its service at all: a sandboxed shell or the network, not the reviewer.
const UNREACHABLE_RE = /routing discovery failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|getaddrinfo|stream disconnected|network (?:error|is unreachable)/i;

/** The real error, plus a hint when the reviewer CLI never reached its service or is not signed in. */
export function reviewerFailureMessage(reviewer, error, { account = null, ownError = error } = {}) {
  const base = `reviewer ${reviewer} failed: ${error || "no output"}`;
  if (isAuthFailure(ownError)) {
    const relogin = RELOGIN[reviewer] ?? REVIEWER_CANDIDATES.find((c) => c.name === reviewer)?.login ?? `sign in to ${reviewer} again`;
    return `${base} — ${reviewer} is not signed in${account ? ` (${account})` : ""}: the session was revoked or expired; sign in again: ${relogin}`;
  }
  return UNREACHABLE_RE.test(String(ownError || "")) ? `${base} — ${reviewer} could not reach its service (a sandboxed shell or the network?); run kj review from an unsandboxed shell` : base;
}

/** installed × authenticated for every candidate, from cheap local checks. */
export async function candidateStatus({ home = os.homedir(), checkBin = checkBinary, env = process.env } = {}) {
  return Promise.all(
    REVIEWER_CANDIDATES.map(async (c) => {
      let installed = false;
      try {
        installed = (await checkBin(c.name)).ok;
      } catch { /* not installed */ }
      // Session-file heuristics, or env keys for CLIs (aider) that carry
      // no session file. Key present ≠ credit left — it is menu signal;
      // the failover only sticks if the candidate actually answers.
      // KJC-TSK-1344: codex and claude keep the account where CODEX_HOME / CLAUDE_CONFIG_DIR say.
      const files = agentAuthFiles(c.name, { home, env }) ?? c.authPaths.map((p) => path.join(home, p));
      const authenticated =
        files.some((f) => existsSync(f)) ||
        (c.authEnv || []).some((name) => Boolean(env[name]));
      return { ...c, installed, authenticated };
    }),
  );
}

/**
 * First candidate that is installed, authenticated, has a kj adapter and is
 * not excluded (the exhausted reviewer and the host — the brain NEVER
 * reviews itself).
 */
export function pickQuotaFallback(statuses, { exclude = [] } = {}) {
  const found = statuses.find(
    (s) => s.installed && s.authenticated && !s.adapterPending && !exclude.includes(s.name),
  );
  return found ? found.name : null;
}

/** Human/agent-readable menu: tier, state, and the exact command per candidate. */
export function formatCandidateMenu(statuses, { exclude = [] } = {}) {
  const lines = statuses
    .filter((s) => !exclude.includes(s.name))
    .map((s) => {
      let state = "no instalado";
      if (s.authenticated) state = "logado";
      else if (s.installed) state = "instalado, SIN login";
      let action = "";
      if (!s.authenticated) {
        action = s.installed || !s.install ? ` — login: ${s.login}` : ` — instalar: ${s.install}`;
      }
      const pending = s.adapterPending ? " [adaptador kj pendiente: KJC-TSK-0729]" : "";
      return `  - ${s.name} (${s.tier}) · ${state}${action}${pending}`;
    });
  return `Candidatos a reviewer:\n${lines.join("\n")}\nElige uno, haz su login y fija roles.reviewer.provider — o pasa --reviewer <nombre>.`;
}
