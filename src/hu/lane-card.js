/**
 * HU-6370: a lane named HU-N-... must be a card of the board. Named after a pull request or a plain
 * issue, its merge later asks to move a card that does not exist.
 */
import { execFileSync } from "node:child_process";
import { listBoardCards } from "./board-lookup.js";
import { BOARD_FILE, isLegacyLocal, readBoardConfig } from "./board-config.js";
import { pinGhIdentity } from "./gh-identity.js";
import { HU_LABEL } from "./github-board.js";

// Same rule as boardCardOf (src/harden/sentinel/sentinel-lib.mjs), which reads the card from the lane's branch:
// keep them identical. A split card (HU-7-A) takes ONE capital letter, so no i flag: "-a-" is a word of the slug.
const LANE_CARD = /^[Hh][Uu]-(\d+)(?![A-Za-z0-9]|\.\d)(-[A-Z](?![A-Za-z0-9]))?/;

const firstLine = (text) => String(text ?? "").trim().split("\n")[0];

/** One short line for why a lookup failed, never the whole command. */
function causeOf(err) {
  if (err.code === "ETIMEDOUT") return "it timed out";
  if (firstLine(err.stderr)) return firstLine(err.stderr);
  const message = firstLine(err.message);
  // The parser names no file.
  if (err.name === "YAMLParseError") return `${BOARD_FILE}: ${message}`;
  return message.startsWith("Command failed:") ? `gh failed with exit code ${err.status}` : message;
}

function warnUnchecked(warn, card, err) {
  warn(`! kj could not check whether ${card} is a card (${causeOf(err)}); the lane is created anyway`);
}

/**
 * What the repo of a GitHub board has under a number its list did not bring: "pull" | "card" | "issue" | null (GitHub says there
 * is no such number, or it is not asked: a local board, another backend, or a zero-padded id, which is never an issue). Any
 * other failure throws. The list stops at the newest 1000 cards and lags behind an adoption, so the issue's own label says
 * whether it is a card.
 */
async function githubKind(projectDir, id, number) {
  const { backend, repo } = await readBoardConfig(projectDir);
  if (backend !== "github" || isLegacyLocal(id)) return null;
  pinGhIdentity({ projectDir });
  let out;
  try {
    out = execFileSync("gh", ["issue", "view", number, "-R", repo, "--json", "url,labels"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
  } catch (err) {
    if (String(err.stderr).includes("Could not resolve to an issue or pull request with the number of")) return null;
    throw err;
  }
  const { url, labels } = JSON.parse(out);
  if (!Array.isArray(labels)) throw new Error("gh answered with no labels");
  if (/\/pull\/\d+$/.test(url)) return "pull";
  return labels.some((l) => l.name === HU_LABEL) ? "card" : "issue";
}

function refusal(card, number, kind) {
  if (kind === "pull") return `${card} is a pull request and no card: create the card first with kj hu add`;
  if (kind === "issue") return `${card} is an issue but no card of the board: kj hu adopt ${number} for that issue, or kj hu add for a new card`;
  return `${card} is no card of the board: create it with kj hu add`;
}

/**
 * Throws when `slug` starts with an HU-N (or a split HU-N-A) that is no card; when the board list, or the lookup of that one
 * card, fails it only calls `warn` (required).
 */
export async function assertLaneCard({ projectDir, slug, warn, listCards = listBoardCards }) {
  const match = LANE_CARD.exec(slug);
  if (!match) return;
  const [, number, letter = ""] = match;
  const parent = `HU-${number}`;
  const card = `${parent}${letter}`;
  let cards;
  try { cards = await listCards(projectDir); } catch (err) {
    warnUnchecked(warn, card, err);
    return;
  }
  // The board may hold a split card by its own id, or only the card it was split from.
  const isIt = (c) => [c.id, c.name, ...(c.refs ?? [])].some((ref) => [card, parent].includes(String(ref).toUpperCase()));
  if (cards.some(isIt)) return;
  let kind;
  try { kind = await githubKind(projectDir, parent, number); } catch (err) {
    warnUnchecked(warn, card, err);
    return;
  }
  if (kind !== "card") throw new Error(refusal(card, number, kind));
}
