/**
 * board-select (KJC-TSK-0709, HU-5775): Linear is the recommended board,
 * the bundled HU Board the fallback for projects without it. Interactive
 * installs ASK and persist the choice; headless installs pick and persist
 * Linear when detected (else the unpersisted hu-board default) and say how
 * to change it. Declared = never asked.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml, parseDocument } from "yaml";
import { detectAvailableBoards } from "./board-access.js";
import { getConfigPath, getProjectConfigPath } from "../config.js";

// "Declared" means the USER wrote state_backend in a config FILE — the
// merged config object always carries the hu-board default (defaults.js),
// so it can never tell a choice from a fallback.
async function declaredStateBackend(projectDir) {
  for (const p of [getProjectConfigPath(projectDir), getConfigPath()]) {
    try {
      const raw = parseYaml(await fs.readFile(p, "utf8")) || {};
      if (raw.state_backend) return { backend: raw.state_backend, boardName: raw.board?.name || null };
    } catch { /* missing or unreadable — keep looking */ }
  }
  return null;
}

async function persistStateBackend(projectDir, backend, boardName) {
  const configPath = getProjectConfigPath(projectDir);
  let source = "";
  try { source = await fs.readFile(configPath, "utf8"); } catch { /* no config yet — create it */ }
  const doc = parseDocument(source || "{}");
  doc.setIn(["state_backend"], backend);
  if (boardName) doc.setIn(["board", "name"], boardName);
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, doc.toString(), "utf8");
  return configPath;
}

/**
 * No one to ask: Linear when detected, PERSISTED so every later command loads
 * the same board; else the hu-board default, unpersisted, naming the alternatives.
 */
async function headlessDefault(boards, projectDir, logger) {
  if (boards.some((b) => b.value === "external:linear")) {
    await persistStateBackend(projectDir, "external", "Linear");
    logger.info?.("⚠ board: using Linear because it was detected, persisted in .karajan/kj.config.yml (state_backend: external, board.name: Linear). To use the HU Board instead, set `state_backend: hu-board` there and re-run kj env install");
    return { backend: "external", boardName: "Linear", source: "default-linear" };
  }
  const others = boards.filter((b) => b.value !== "hu-board").map((b) => b.label).join(", ");
  logger.info?.(`⚠ board: defaulting to the bundled HU Board, but this machine can reach: ${others}. Switch with \`state_backend: external\` + board.name in .karajan/kj.config.yml and re-run kj env install`);
  return { backend: "hu-board", boardName: null, source: "default-informed" };
}

export async function pickStateBackend({ projectDir = process.cwd(), home = os.homedir(), env = process.env, wizard = null, isTTY = false, logger = console } = {}) {
  const declared = await declaredStateBackend(projectDir);
  if (declared) return { ...declared, source: "declared" };
  const boards = detectAvailableBoards({ projectDir, home, env });
  if (boards.every((b) => b.value === "hu-board")) return { backend: "hu-board", boardName: null, source: "default" };
  if (!wizard || !isTTY) return headlessDefault(boards, projectDir, logger);
  logger.info?.("Karajan needs a board (there is no 'none') — pick where card-first work lives:");
  const value = await wizard.select("Which board governs this project?", boards);
  const external = value.startsWith("external:");
  const backend = external ? "external" : value;
  const boardName = external ? value.slice("external:".length) : null;
  await persistStateBackend(projectDir, backend, boardName);
  const suffix = boardName ? ` (${boardName})` : "";
  logger.info?.(`✓ board: ${backend}${suffix} — persisted in .karajan/kj.config.yml`);
  return { backend, boardName, source: "chosen" };
}
