/**
 * HU-6370: a lane named HU-N-... must be a card of the board. Named after a pull request or a plain
 * issue, its merge later asks to move a card that does not exist.
 */
import { execFileSync } from "node:child_process";
import { listBoardCards } from "./board-lookup.js";
import { readBoardConfig } from "./board-config.js";
import { pinGhIdentity } from "./gh-identity.js";

// Same rule as boardCardOf (src/harden/sentinel/sentinel-lib.mjs), which reads the card from the lane's branch:
// keep them identical. A split card (HU-7-A) takes ONE capital letter, so no i flag: "-a-" is a word of the slug.
const LANE_CARD = /^[Hh][Uu]-(\d+)(?![A-Za-z0-9]|\.\d)(-[A-Z](?![A-Za-z0-9]))?/;

/** "pull" | "issue" | null (no such number, or gh cannot say): only asked on a GitHub board. */
async function githubKind(projectDir, number) {
  try {
    if ((await readBoardConfig(projectDir)).backend !== "github") return null;
    pinGhIdentity({ projectDir });
    const out = execFileSync("gh", ["issue", "view", number, "--json", "url"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000 });
    return /\/pull\/\d+$/.test(JSON.parse(out).url) ? "pull" : "issue";
  } catch { return null; }
}

function refusal(card, number, kind) {
  if (kind === "pull") return `${card} is a pull request and no card: create the card first with kj hu add`;
  if (kind === "issue") return `${card} is an issue but no card of the board: kj hu adopt ${number} for that issue, or kj hu add for a new card`;
  return `${card} is no card of the board: create it with kj hu add`;
}

/** Throws when `slug` starts with an HU-N (or a split HU-N-A) that is no card; when the board cannot be read it only calls `warn` (required). */
export async function assertLaneCard({ projectDir, slug, warn, listCards = listBoardCards }) {
  const match = LANE_CARD.exec(slug);
  if (!match) return;
  const [, number, letter = ""] = match;
  const parent = `HU-${number}`;
  const card = `${parent}${letter}`;
  let cards;
  try { cards = await listCards(projectDir); } catch (err) {
    warn(`! kj could not check whether ${card} is a card (${err.message}); the lane is created anyway`);
    return;
  }
  // The board may hold a split card by its own id, or only the card it was split from.
  const isIt = (c) => [c.id, c.name, ...(c.refs ?? [])].some((ref) => [card, parent].includes(String(ref).toUpperCase()));
  if (!cards.some(isIt)) throw new Error(refusal(card, number, await githubKind(projectDir, number)));
}
