// HU-5200: what kj wrote outside the projects, and (HU-5223) runs, on this machine now. It reads, it never writes.
import path from "node:path";
import { parse } from "smol-toml";
import { readIfPresent } from "../../packages/ai-trash/src/atomic-write.js";
import { isOwn } from "../../packages/ai-trash/src/install.js";
import { removeCodexMcpBlock } from "../../scripts/codex-mcp-block.js";
import { claudeConfigFile, codexHome } from "../utils/agent-home.js";
import { collectRuntime } from "./runtime.js";

const SHELL_LINES = /(^|\n)\n?# karajan-code env\n\[ -f "([^"\n]+)" \] && source "\2"(?:\n|$)/g;
const LEFT = {
  "~/.karajan, ~/.kj, ~/.ai-trash": "data: your boards, plans, keys and copies of deleted files",
  "docker volumes, images and networks": "kj removes none: docker volume ls, docker image ls, docker network ls",
  "daemons with no pid file": "kj board stop; kj watch stop in their project",
  "each project's files": "its git hooks (git config --unset core.hooksPath), .karajan/, .mcp.json and kj's lines in .claude/settings.local.json",
  "npm tools kj may have installed": "others may use them: npm rm -g <name> of squeezr-ai, @tobilu/qmd, openskills, lighthouse, @anthropic-ai/claude-code, @openai/codex",
  "other tools": "rtk init -g --uninstall; qmd collection remove <name>; claude mcp remove chrome-devtools; ~/.local/bin (osv-scanner, semgrep, kj)",
  "other agent accounts": "run this again with their CLAUDE_CONFIG_DIR or CODEX_HOME",
  "kj itself": "npm rm -g @karajan-family/code",
};

const isBin = (command, ...names) => typeof command === "string" && names.includes(path.basename(command).replace(/\.(cmd|exe)$/i, ""));
/** One of kj's MCP binaries, or the entry postinstall writes: node on the server of its own cwd. */
const isKjServer = (name, server) => isBin(server?.command, "karajan-mcp", "kj-rag-mcp")
  || (name === "karajan-mcp" && isBin(server?.command, "node") && typeof server.cwd === "string" && server.args?.[0] === path.join(server.cwd, "src", "mcp", "server.js"));

function dropTrashHooks({ hooks }) {
  const entries = hooks?.PreToolUse;
  const hasOwn = (entry) => Array.isArray(entry?.hooks) && entry.hooks.some(isOwn);
  if (!Array.isArray(entries) || !entries.some(hasOwn)) return "";
  const foreign = (entry) => ({ ...entry, hooks: entry.hooks.filter((h) => !isOwn(h)) });
  hooks.PreToolUse = entries.map((e) => (hasOwn(e) ? foreign(e) : e)).filter((e, i) => e === entries[i] || e.hooks.length > 0);
  return "kj-trash hook";
}

function dropKjServers({ mcpServers, projects }) {
  const scopes = [["user", mcpServers], ...Object.entries(projects ?? {}).map(([dir, project]) => [dir, project?.mcpServers])];
  const own = scopes.flatMap(([scope, servers]) => Object.keys(servers ?? {}).filter((name) => isKjServer(name, servers[name])).map((name) => ({ scope, servers, name })));
  for (const { servers, name } of own) delete servers[name];
  return own.map(({ scope, name }) => `${name} (${scope})`).join(", ");
}

/** Only a file that serializes back to itself is rewritten: in any other, foreign bytes would change. */
const editJson = (drop) => (text) => {
  let data;
  try { data = JSON.parse(text); } catch { return { note: "not valid JSON" }; }
  const end = text.slice(text.trimEnd().length);
  const indent = [2, 4, "\t", 0].find((i) => JSON.stringify(data, null, i) + end === text);
  const what = drop(data ?? {});
  if (what && indent === undefined) return { note: `hand-formatted, remove it yourself: ${what}` };
  return { what, text: JSON.stringify(data, null, indent) + end };
};

function editCodex(toml) {
  const text = removeCodexMcpBlock(toml, parse);
  return text === null ? { note: "its karajan-mcp entry is not just kj's marked block: remove it yourself" } : { what: text !== toml && "karajan-mcp", text };
}

function editShell(profile) {
  const text = profile.replace(SHELL_LINES, "$1");
  return { what: text !== profile && "karajan.env line", text, note: text.includes("# karajan-code env") && "kj's marker is not followed by kj's line: remove it yourself" };
}

async function addFile({ items, left }, kind, file, edit) {
  try {
    const previous = await readIfPresent(file);
    const { what, text, note } = previous === null ? {} : edit(previous);
    if (what) items.push({ kind, what: `${what} in ${file}`, action: "remove", file, previous, text });
    if (note) left.push({ what: file, why: note });
  } catch (error) {
    left.push({ what: file, why: `not read (${error.code ?? error.name})` });
  }
}

/** @returns {Promise<{ items: object[], left: { what: string, why: string }[] }>} */
export async function collectPlan({ home, env, runtime }) {
  const plan = { items: [], left: [] };
  await addFile(plan, "hook", path.join(home, ".claude", "settings.json"), editJson(dropTrashHooks));
  for (const file of new Set([path.join(home, ".claude.json"), claudeConfigFile({ home, env })])) await addFile(plan, "mcp", file, editJson(dropKjServers));
  for (const dir of new Set([path.join(home, ".codex"), codexHome({ home, env })])) await addFile(plan, "mcp", path.join(dir, "config.toml"), editCodex);
  for (const name of [".bashrc", ".zshrc"]) await addFile(plan, "shell", path.join(home, name), editShell);
  const running = await collectRuntime(runtime);
  plan.items.push(...running.items);
  plan.left.push(...running.left, ...Object.entries(LEFT).map(([what, why]) => ({ what, why })));
  return plan;
}
