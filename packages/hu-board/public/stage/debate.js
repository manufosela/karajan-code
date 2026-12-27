// HU-6187: the notebook debates the stage shows, picked, drawn and placed. Pure.
import { columnOf } from './cards.js';
import { WORKSHOP, workshopAt } from './layout.js';
import { lineGroups } from './line-layout.js';

/** The notebook holds at most this many rounds; two debates at most are shown, on rugs of this radius, each `gap` from its edge of the free floor. */
export const DEBATE = { rounds: 3, seats: 2, radius: 1.75, z: 5, gap: 0.15 };

/** Where seat `i` stands: side by side on the free floor between the workshops' second column and the warehouse, seat 0 by its left edge, seat 1 by its right. */
export function debateAt(i) {
  const left = workshopAt(1, 1).x + WORKSHOP.width / 2;
  const right = lineGroups(1).find((g) => g.id === 'warehouse').from;
  const inset = DEBATE.radius + DEBATE.gap;
  return { x: i === 0 ? left + inset : right - inset, z: DEBATE.z };
}

const ORDER = ['debating', 'stopped', 'signed'];

/** The debates to show, at most two: live ones, and ended ones while their card is in progress. */
export function shownDebates(lanes, cards) {
  const doing = new Set((cards ?? []).filter((c) => columnOf(c.status) === 'doing').map((c) => c.id));
  const found = (lanes ?? [])
    .filter((l) => l.debate)
    .map((l) => ({ lane: l.lane, title: (cards ?? []).find((c) => c.id === l.debate.card)?.title ?? null, debate: l.debate }))
    .filter(({ debate }) => ORDER.includes(debate.state) && (debate.state === 'debating' || doing.has(debate.card)));
  const rank = (e) => ORDER.indexOf(e.debate.state);
  return found.toSorted((a, b) => rank(a) - rank(b)).slice(0, DEBATE.seats);
}

const same = (a, b) => a.lane === b.lane && a.debate.card === b.debate.card;

/** Keep each seated debate in its seat with its new content; new ones take the first free seat. */
export function seatDebates(seats, shown) {
  const kept = seats.map((seat) => (seat && shown.find((s) => same(s, seat))) || null);
  const fresh = shown.filter((s) => !kept.some((k) => k && same(k, s)));
  return kept.map((seat) => seat ?? fresh.shift() ?? null);
}

function markOf(turn) {
  if (!turn) return null;
  return turn.agree ? 'agrees' : 'adds';
}

function titleOf(debate) {
  const { rounds, panel, state } = debate;
  if (state === 'signed') return 'signed';
  if (state !== 'stopped') return `round ${Math.min(Math.max(rounds.length, 1), DEBATE.rounds)} of ${DEBATE.rounds}`;
  const taken = rounds.length >= DEBATE.rounds && panel.every(({ role }) => rounds[DEBATE.rounds - 1].some((t) => t.role === role));
  return taken ? 'no agreement' : 'stopped';
}

/** How a debate looks: its title, tone, who speaks, whether Solomon judges from outside, and a row per seat. */
export function debateLook(debate) {
  const title = titleOf(debate);
  const rows = debate.panel.map(({ role, agent }) => ({
    role,
    agent,
    marks: Array.from({ length: DEBATE.rounds }, (_, r) => markOf(debate.rounds[r]?.find((t) => t.role === role))),
  }));
  const judge = title === 'no agreement' && !debate.panel.some(({ role }) => role === 'solomon');
  return { title, tone: debate.state, turn: debate.turn ?? null, judge, rows };
}
