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

const replicaOrder = (card, replicaBoard) => (card.external_ref
  ? `move ${card.external_ref} to In Progress in ${replicaBoard ?? "its board"} now, through that board's MCP; if that MCP does not connect, stop and ask your user to reconnect it`
  : null);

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
export async function takeAction({ ref, findCard, move, who, emit, service = "the board", replicaBoard = null }) {
  if (!ref) throw new Error("usage: kj hu take <id>");
  let result;
  try {
    result = await findAndMove({ ref, findCard, move, who });
  } catch (err) {
    if (!isOffline(err)) throw err;
    throw new Error(`${service} did not answer (${err.message}): reconnect it and run again; ${ref} was not taken, and kj does not work a card it could not mark in progress`, { cause: err });
  }
  const { card, taken, warning } = result;
  const replica = replicaOrder(card, replicaBoard);
  const human = [`✓ ${card.id} is in progress`, warning && `⚠ ${warning}`, replica && `→ ${replica}`].filter(Boolean).join("\n");
  return emit({ id: card.id, status: "running", taken, replica, warning }, human);
}
