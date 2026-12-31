/**
 * HU-6370: a lane named HU-N-... must be a card of the board. Named after a pull request or a plain
 * issue, its merge later asks to move a card that does not exist.
 */
import { execFileSync } from "node:child_process";
import { listBoardCards } from "./board-lookup.js";
import { isLegacyLocal, readBoardConfig } from "./board-config.js";
import { pinGhIdentity } from "./gh-identity.js";
import { HU_LABEL } from "./github-board.js";

// Same rule as boardCardOf (src/harden/sentinel/sentinel-lib.mjs), which reads the card from the lane's branch:
// keep them identical. A split card (HU-7-A) takes ONE capital letter, so no i flag: "-a-" is a word of the slug.
const LANE_CARD = /^[Hh][Uu]-(\d+)(?![A-Za-z0-9]|\.\d)(-[A-Z](?![A-Za-z0-9]))?/;

/**
 * What the repo of a GitHub board has under a number its list did not bring: "pull" | "card" | "issue" | null (no such number,
 * gh cannot say, or a zero-padded id, which is never an issue). The list stops at the newest 1000 cards and lags behind an
 * adoption, so the issue's own label says whether it is a card.
 */
async function githubKind(projectDir, id, number) {
  try {
    const { backend, repo } = await readBoardConfig(projectDir);
    if (backend !== "github" || isLegacyLocal(id)) return null;
    pinGhIdentity({ projectDir });
    const out = execFileSync("gh", ["issue", "view", number, "-R", repo, "--json", "url,labels"], { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000 });
    const { url, labels } = JSON.parse(out);
    if (/\/pull\/\d+$/.test(url)) return "pull";
    return labels.some((l) => l.name === HU_LABEL) ? "card" : "issue";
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
  if (cards.some(isIt)) return;
  const kind = await githubKind(projectDir, parent, number);
  if (kind !== "card") throw new Error(refusal(card, number, kind));
}
