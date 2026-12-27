/**
 * role-env — env allowlist for agent subprocesses (KJC-TSK-0693).
 *
 * Agents inherit only what their function requires: system essentials, the
 * spawned CLI's own auth/config vars, and KJ_* lane vars. Long-lived secrets
 * that no agent needs (cloud keys, registry tokens, DB URLs) never reach the
 * child, so a compromised agent or an injected prompt cannot exfiltrate them.
 * Escapes: `security.env_passthrough` (exact names or trailing-* globs) and
 * `security.env_allowlist: false` to disable filtering entirely.
 */

// Non-secret locator and identity vars (HU-5194): the project's own tests, git and
// the Sentinel hooks (which run kj) need them. Directories, names and flags only,
// never a credential.
import { isMultiProviderHost } from "../config/role-resolver.js";

export const LOCATOR_VARS = [
  // kj and gh locations (a config DIRECTORY, never GH_TOKEN/GITHUB_TOKEN).
  "KARAJAN_HOME", "KJ_HOME", "GH_CONFIG_DIR",
  // git config locations and commit identity.
  "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM",
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL",
  "GIT_SSH",
  // JVM and Go toolchains.
  "JAVA_HOME", "GRADLE_USER_HOME",
  "GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE",
  // Python toolchains.
  "PYTHONPATH", "VIRTUAL_ENV", "UV_CACHE_DIR", "POETRY_HOME", "PIPX_HOME",
  "CONDA_PREFIX", "CONDA_DEFAULT_ENV",
  // Node, Bun and Rust toolchains.
  "NVM_DIR", "NVM_BIN", "PNPM_HOME", "BUN_INSTALL", "CARGO_HOME", "RUSTUP_HOME",
  // Docker endpoint, browsers, display and host identity.
  "DOCKER_HOST", "DOCKER_CONTEXT", "PLAYWRIGHT_BROWSERS_PATH",
  "DISPLAY", "WAYLAND_DISPLAY", "HOSTNAME", "PWD",
  // TLS trust: certificate files and directories, not keys.
  "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
  // HU-5272: session bus (the keyring holding CLI logins), X auth cookie file,
  // gpg agent socket, kj's squeezr proxy port and the git editor: local handles.
  "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "GPG_AGENT_INFO", "SQUEEZR_PORT", "GIT_EDITOR",
];

const EXACT = new Set([
  ...LOCATOR_VARS,
  "PATH", "Path", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "COLORTERM", "LANG",
  "TZ", "TMPDIR", "TMP", "TEMP", "EDITOR", "CI", "OLLAMA_HOST",
  // Windows child-process essentials: executable resolution and profile dirs.
  "SystemRoot", "SYSTEMROOT", "windir", "COMSPEC", "ComSpec", "PATHEXT",
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  // SSH agent socket: local-only handle, needed for git fetch/pull over SSH
  // inside worktrees. Unusable off-machine, unlike a long-lived token.
  "SSH_AUTH_SOCK", "SSH_AGENT_PID",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
  "http_proxy", "https_proxy", "no_proxy",
]);

// Per-CLI auth/config families. GOOGLE_ covers GOOGLE_APPLICATION_CREDENTIALS
// (gemini via Vertex); npm_ covers npm_config_* that Node tooling reads.
// System families match case-sensitively (npm_ must never catch NPM_TOKEN).
const PREFIXES = ["LC_", "XDG_", "KJ_", "NODE_", "npm_"];

// Provider families match case-insensitively (HU-5272: openai_base_url).
const PROVIDER_PREFIXES = [
  "ANTHROPIC_", "CLAUDE", "OPENAI_", "CODEX", "GEMINI", "GOOGLE_",
  "QWEN", "DASHSCOPE_", "OPENCODE", "AIDER_", "OPENROUTER_",
];

// Vars only ONE agent authenticates with — granting them globally would
// defeat the point (the coder does not need your GitHub token; copilot does).
// HU-5272: provider families a multi-model host can be configured with.
export const MULTI_PROVIDER_PREFIXES = [
  "AWS_", "AZURE_", "GROQ_", "DEEPSEEK_", "MISTRAL_", "XAI_", "TOGETHER_", "FIREWORKS_",
  "CEREBRAS_", "ZHIPU_", "MOONSHOT_", "KIMI_", "OLLAMA_", "LMSTUDIO_", "HF_", "HUGGINGFACE_", "VERTEX",
];

export const AGENT_EXTRAS = {
  copilot: ["GITHUB_", "GH_"],
  kimi: ["KIMI_", "MOONSHOT_"],
  // opencode's GitHub Copilot provider.
  opencode: ["GITHUB_TOKEN", "COPILOT_"],
};

/** Case-insensitive provider prefixes the given agent may receive. */
export function providerPrefixesFor(agent) {
  const multi = agent && isMultiProviderHost(agent) ? MULTI_PROVIDER_PREFIXES : [];
  return [...PROVIDER_PREFIXES, ...multi, ...(AGENT_EXTRAS[agent] || [])].map((p) => p.toUpperCase());
}

const matches = (pattern, key) =>
  pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern;

/**
 * Filter an environment down to what the given agent's subprocess needs.
 * @param {Record<string,string|undefined>} base - env to filter
 * @param {{agent?: string|null, passthrough?: string[]}} [opts]
 * @returns {Record<string,string|undefined>}
 */
export function buildAgentEnv(base = process.env, { agent = null, passthrough = [] } = {}) {
  const providers = providerPrefixesFor(agent);
  const out = {};
  for (const [key, value] of Object.entries(base)) {
    const upper = key.toUpperCase();
    if (EXACT.has(key) || PREFIXES.some((p) => key.startsWith(p))
      || providers.some((p) => upper.startsWith(p)) || passthrough.some((p) => matches(p, key))) {
      out[key] = value;
    }
  }
  return out;
}
