/**
 * Board access verification (KJC-TSK-0685). User rule: Karajan does not
 * run without a board — it is what guarantees ordered, card-first work and
 * meaningful lanes. There is NO "none". init/env-install verify an
 * OPERATIONAL access path to the declared backend:
 *   - hu-board       → always ok (ships inside the kj tarball).
 *   - planning-game  → its MCP appears in a host agent config.
 *   - external       → the named board's MCP appears in a host agent
 *                      config, OR an API token is exported (conventional
 *                      env var, or the one declared in board.token_env).
 * Detection is presence-based and format-agnostic (the MCP config files
 * are scanned as text) — v1 verifies a path exists, not connectivity.
 * Offered boards (HU-5775): Linear first (recommended), then the HU Board
 * (fallback without Linear), then other external boards. The Planning Game
 * is ad hoc: never offered, only verified when a project declares it.
 */
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeConfigFile, codexHome } from "../utils/agent-home.js";

const TOKEN_CONVENTIONS = {
  linear: ["LINEAR_API_KEY"],
  trello: ["TRELLO_TOKEN", "TRELLO_API_KEY"],
  jira: ["JIRA_API_TOKEN"],
  github: ["GITHUB_TOKEN", "GH_TOKEN"],
  asana: ["ASANA_ACCESS_TOKEN"],
};

// KJC-TSK-1344: claude and codex configs of the account CLAUDE_CONFIG_DIR / CODEX_HOME select.
function mcpConfigPaths(projectDir, home, env = process.env) {
  return [
    path.join(projectDir, ".mcp.json"),
    claudeConfigFile({ home, env }),
    path.join(codexHome({ home, env }), "config.toml"),
    path.join(home, ".gemini", "settings.json"),
  ];
}

function mcpConfigsMention(slug, projectDir, home, env) {
  const needle = slug.toLowerCase();
  for (const p of mcpConfigPaths(projectDir, home, env)) {
    try {
      if (existsSync(p) && readFileSync(p, "utf8").toLowerCase().includes(needle)) return p;
    } catch { /* unreadable config — keep looking */ }
  }
  return null;
}

/** How an external board is reachable from here, or null. */
function detectionHint(slug, projectDir, home, env) {
  const token = TOKEN_CONVENTIONS[slug].find((k) => env[k]);
  if (token) return `token ${token}`;
  return mcpConfigsMention(slug, projectDir, home, env) ? "MCP detected" : null;
}

/**
 * Boards reachable from this machine (KJC-TSK-0709), in the order they are
 * offered. Presence-based, like verifyBoardAccess — an OPTION list, not a
 * connectivity check.
 */
export function detectAvailableBoards({ projectDir = process.cwd(), env = process.env, home = os.homedir() } = {}) {
  const linear = [];
  const others = [];
  for (const slug of Object.keys(TOKEN_CONVENTIONS)) {
    const hint = detectionHint(slug, projectDir, home, env);
    if (!hint) continue;
    const value = `external:${slug}`;
    if (slug === "linear") linear.push({ value, label: `Linear (recommended, ${hint})` });
    else others.push({ value, label: `${slug} (${hint})` });
  }
  const huBoard = { value: "hu-board", label: "HU Board (bundled, for projects without Linear)" };
  return [...linear, huBoard, ...others];
}

export function verifyBoardAccess({ config = {}, projectDir = process.cwd(), env = process.env, home = os.homedir() } = {}) {
  const backend = config.state_backend || "hu-board";

  if (backend === "planning-game") {
    const hit = mcpConfigsMention("planning-game", projectDir, home, env);
    if (hit) return { ok: true, backend, via: `planning-game MCP (${hit})` };
    return {
      ok: false, backend,
      needed: ["configure the planning-game MCP in your host agent (project .mcp.json or the agent's global config)"],
    };
  }

  if (backend === "external") {
    const name = String(config.board?.name || "").trim();
    if (!name) return { ok: false, backend, needed: ["declare board.name in kj.config.yml (e.g. Linear, Trello, Jira, GitHub Issues)"] };
    const slug = name.toLowerCase().split(/\s+/)[0];
    const hit = mcpConfigsMention(slug, projectDir, home, env);
    if (hit) return { ok: true, backend, via: `${name} MCP detected (${hit})` };
    const tokenEnvs = config.board?.token_env ? [config.board.token_env] : (TOKEN_CONVENTIONS[slug] || []);
    const found = tokenEnvs.find((k) => env[k]);
    if (found) return { ok: true, backend, via: `API token ${found}` };
    return {
      ok: false, backend, name,
      needed: [
        `configure the ${name} MCP in your host agent (project .mcp.json or the agent's global config), or`,
        tokenEnvs.length > 0
          ? `export an API token: ${tokenEnvs.join(" or ")}`
          : "declare board.token_env in kj.config.yml and export that variable",
      ],
    };
  }

  return { ok: true, backend: "hu-board", via: "bundled HU Board" };
}
