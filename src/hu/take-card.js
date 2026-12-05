// KJC-TSK-1880 (ADR 0073): a card kj takes is in progress, on every board, or kj stops.
import { isOffline } from "./board-errors.js";

const CLOSED = new Set(["done", "skipped"]);

function refuseUntakeable(ref, card, who) {
  if (!card) throw new Error(`${ref} not found: see kj hu list`);
  if (CLOSED.has(card.status)) {
    throw new Error(`${ref} is ${card.status}: kj does not work a closed card; reopen it with kj hu move ${ref} pending, or take another`);
  }
  if (card.claimed_by && card.claimed_by !== who) {
    throw new Error(`${ref} is held by ${card.claimed_by}: ask them, or take it explicitly with kj hu move ${ref} running --release`);
  }
}

/** The replica id of a card's external ref: its first part once migration metadata ("was HU-0001") is dropped, or null. */
export function replicaIdOf(ref) {
  return String(ref ?? "").split("·").map((part) => part.trim()).find((part) => part && !part.startsWith("was ")) ?? null;
}

const replicaOrder = (replicaId, replicaBoard) => (replicaId
  ? `move ${replicaId} to In Progress in ${replicaBoard ?? "its board"} now, through that board's MCP; if that MCP does not connect, stop and ask your user to reconnect it`
  : null);

/** The slug naming the MCP server of the replica's board, detected as src/environment/board-access.js does. */
export function replicaMcpOf(config) {
  if (config?.state_backend === "external") {
    const name = String(config.board?.name ?? "").trim();
    return name ? name.toLowerCase().split(/\s+/)[0] : null;
  }
  if (config?.state_backend === "planning-game" || config?.planning_game?.enabled === true) return "planning-game";
  return null;
}

async function findAndMove({ ref, findCard, move, who }) {
  const card = await findCard(ref);
  refuseUntakeable(ref, card, who);
  const mine = Boolean(who) && card.status === "running" && card.claimed_by === who;
  const moved = mine ? null : await move();
  return { card, taken: !mine, warning: moved?.warning ?? null };
}

/**
 * `kj hu take <id>`: the card ends running and reserved, or the command throws saying why.
 * The replica line is the order for the agent: it moves the card's replica on the external board.
 * Next step of epic KJC-PCS-0124: the Sentinel holds code edits until that replica moves.
 */
export async function takeAction({ ref, findCard, move, who, emit, service = "the board", replicaBoard = null, replicaMcp = null }) {
  if (!ref) throw new Error("usage: kj hu take <id>");
  let result;
  try {
    result = await findAndMove({ ref, findCard, move, who });
  } catch (err) {
    if (!isOffline(err)) throw err;
    throw new Error(`${service} did not answer (${err.message}): reconnect it and run again; ${ref} was not taken, and kj does not work a card it could not mark in progress`, { cause: err });
  }
  const { card, taken, warning } = result;
  const replicaId = replicaIdOf(card.external_ref);
  const replica = replicaOrder(replicaId, replicaBoard);
  const human = [`✓ ${card.id} is in progress`, warning && `⚠ ${warning}`, replica && `→ ${replica}`].filter(Boolean).join("\n");
  return emit({ id: card.id, status: "running", taken, replica, replicaRef: replicaId, replicaMcp: replicaId ? replicaMcp : null, warning }, human);
}

const notOnBoard = (card) =>
  `${card.huId} is not on this project's task board, so kj cannot mark it in progress: turn on the connector of the board it lives on (kj hu backend linear|github), or add it with kj hu add "${card.title ?? "<title>"}" --ref ${card.huId}, then work it`;

/**
 * KJC-TSK-1884 (ADR 0073): kj code --card and kj test --card take the card before any agent works it,
 * always through kj hu take on the board the project uses (the HU Board or its connector).
 */
export async function takeCard({ config, card, hu }) {
  if (!card) return null;
  const huCommand = hu ?? (await import("../commands/hu.js")).huCommand;
  try {
    return await huCommand({ config, action: "take", args: [card.huId], flags: {} });
  } catch (err) {
    if (card.external && /not found/.test(err?.message ?? "")) throw new Error(notOnBoard(card), { cause: err });
    throw err;
  }
}
