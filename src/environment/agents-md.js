/**
 * One file of agent rules: AGENTS.md (KJC-TSK-1504). Claude Code reads it when
 * the project has no CLAUDE.md, and Gemini CLI once .gemini/settings.json names
 * it. kj no longer writes CLAUDE.md or GEMINI.md: this moves what a person wrote
 * in them into AGENTS.md and removes the old file, so no copy is left to drift.
 */
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { findManagedBlock } from "../utils/managed-markers.js";

export const AGENTS_FILE = "AGENTS.md";
export const LEGACY_AGENT_FILES = ["CLAUDE.md", "GEMINI.md"];

const OPEN_MARKER = />>> kj:managed:([\w-]+) v\d+ >>>/;

/** The source without kj's managed blocks; every other line as it was. */
function withoutBlocks(source) {
  let lines = source.split("\n");
  for (;;) {
    const id = lines.map((l) => OPEN_MARKER.exec(l)?.[1]).find(Boolean);
    const block = id ? findManagedBlock(lines.join("\n"), id) : { found: false };
    if (!block.found) break;
    const after = lines.slice(block.endLine + 1);
    // A block that ended the file leaves the line above it its own newline.
    lines = [...lines.slice(0, block.startLine), ...(after.length > 0 ? after : [""])];
  }
  return lines.join("\n");
}

/** What a person wrote in an agent file: everything outside kj's managed blocks. */
export const handWritten = (source = "") => withoutBlocks(source).trim();

const paragraphs = (text) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
// HU-4532: an import of AGENTS.md is the bridge to it, not a rule: it is never moved into AGENTS.md.
const IMPORTS_AGENTS = /^@(?:\.\/)?AGENTS\.md$/;
/** HU-5202: a file whose own text imports AGENTS.md already loads it: kj never moves nor deletes it. */
export const importsAgents = (source) => handWritten(source).split("\n").some((line) => IMPORTS_AGENTS.test(line.trim()));
const withoutAgentsImport = (text) => text.split("\n").filter((line) => !IMPORTS_AGENTS.test(line.trim())).join("\n");

const POINTER_MAX_CHARS = 240;
const isHeading = (line) => /^#{1,6}\s/.test(line.trim());
// Sentences end at . ! ? followed by space or end, and at every line break.
const sentencesOf = (lines) =>
  lines.flatMap((line) => line.split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter(Boolean);
// HU-5128: a short note is part of the bridge only when EVERY sentence names AGENTS.md,
// so no sentence can carry a rule ("See AGENTS.md. Never commit secrets.").
const isBridgePart = (paragraph) => {
  const lines = paragraph.split("\n").filter((line) => !isHeading(line));
  const sentences = sentencesOf(lines);
  if (sentences.length === 0) return true;
  return lines.join(" ").length < POINTER_MAX_CHARS && sentences.every((s) => /AGENTS\.md/.test(s));
};

/**
 * A legacy file that only imports AGENTS.md, plus headings and short pointer
 * paragraphs naming it, holds no copy that could drift (HU-4532, HU-4549, HU-5128).
 */
export const onlyBridgesToAgents = (source) => {
  const own = handWritten(source);
  if (paragraphs(own).length === 0) return false;
  const rest = paragraphs(withoutAgentsImport(own));
  if (rest.length === 0) return true;
  return importsAgents(source) && rest.every(isBridgePart);
};

/** HU-5202: CLAUDE.md and AGENTS.md are one file through a link, in either direction. */
export const linkedToAgents = (projectDir, file) => {
  const paths = [file, AGENTS_FILE].map((f) => join(projectDir, f));
  return paths.every((p) => existsSync(p)) && realpathSync(paths[0]) === realpathSync(paths[1]);
};

const BLOCK_MARKER = />>> kj:managed:|<<< kj:managed:/;
const linesOf = (text) => text.split(/\r?\n/).filter((line) => line.trim());

/** AGENTS.md with the paragraphs of `source` it lacks; null when a line would be lost or altered. */
function mergeInto(agents, source) {
  const known = new Set(paragraphs(handWritten(agents)));
  const moved = paragraphs(handWritten(source)).filter((p) => !known.has(p));
  const base = agents.trimEnd();
  const prefix = base ? `${base}\n\n` : "";
  const merged = moved.length > 0 ? `${prefix}${moved.join("\n\n")}\n` : agents;
  const own = handWritten(merged);
  const present = new Set(linesOf(own));
  // An unbalanced marker would let the next regeneration swallow what moved after it.
  const lossless = !BLOCK_MARKER.test(own) && linesOf(withoutBlocks(source)).every((line) => present.has(line));
  return lossless ? { agents: merged, moved: moved.length } : null;
}

/** What kj says of one legacy file, moved or kept. */
export const migrationLine = ({ file, moved, kept }, dryRun = false) => {
  if (kept) return `${file} kept: kj cannot move it into AGENTS.md without loss; move its lines by hand`;
  const verb = dryRun ? "would move" : "moved";
  return `${file}: ${verb} into AGENTS.md (${moved} paragraph(s) written by hand)`;
};

/**
 * Move the hand-written part of CLAUDE.md and GEMINI.md into AGENTS.md (only the
 * paragraphs it does not already hold) and delete the old files, if nothing is lost.
 * One that imports AGENTS.md only loses kj's blocks (HU-5202). In a Rulesync
 * repo its rule source owns the agent files (KJC-TSK-0879): nothing moves.
 * @returns {{file: string, moved: number, kept?: boolean}[]} one entry per file moved, or kept as the move loses
 */
export function migrateLegacyAgentFiles({ projectDir, dryRun = false, rulesync = false }) {
  if (rulesync) return [];
  const agentsPath = join(projectDir, AGENTS_FILE);
  let agents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "";
  const migrated = [];
  for (const file of LEGACY_AGENT_FILES) {
    const legacyPath = join(projectDir, file);
    if (!existsSync(legacyPath) || linkedToAgents(projectDir, file)) continue;
    const source = readFileSync(legacyPath, "utf8");
    if (importsAgents(source)) {
      const own = withoutBlocks(source);
      if (!dryRun && own !== source) writeFileSync(legacyPath, own);
      continue;
    }
    const merge = mergeInto(agents, source);
    migrated.push(merge ? { file, moved: merge.moved } : { file, moved: 0, kept: true });
    if (!merge) continue;
    agents = merge.agents;
    if (dryRun) continue;
    // Written before the old file goes: a failed write loses nothing.
    if (merge.moved > 0) writeFileSync(agentsPath, agents);
    rmSync(legacyPath);
  }
  return migrated;
}
