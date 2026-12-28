// KJC-TSK-1625 (asked by the maintainer on 2026-11-14): the things of the hall say what they are
// under the pointer: the "Ready to release" table, the stack of finished workshops and the task
// wall. Each is a box in the factory's frame; the box under the pointer on screen is the one.
// Pure: workshop-pointer.js projects the boxes and shows the tooltip.
import { columnOf } from './cards.js';
import { DEBATE, debateAt, debateLook } from './debate.js';
import { releaseAt, wallAt } from './layout.js';
import { mailTip } from './mail-tip.js';
import { readyToRelease } from './release.js';
import { STACK, stackSpot } from './finished-stack.js';

const box = (id, [x0, y0, z0], [x1, y1, z1]) => ({ id, min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });
const half = STACK.size / 2;

/** KJC-TSK-1638: the mailbox's box where the hall puts it (layout.js mailboxSpot; mailbox.js its size). */
const mailboxBox = ({ x, z, scale }) => box('mailbox', [x - 0.8 * scale, 0, z - scale], [x + 0.8 * scale, 3.3 * scale, z + scale]);

/** HU-6192: a shown debate's box, `debate-<seat>`: its rug and the sign over it. */
const debateBox = (i) => {
  const { x, z } = debateAt(i);
  const r = DEBATE.radius;
  return box(`debate-${i}`, [x - r, 0, z - r], [x + r, 3.3, z + r]);
};

/** HU-6192: the boxes of the `seats` that hold a debate, before every other thing. */
const debateBoxes = (seats) => seats.flatMap((seat, i) => (seat ? [debateBox(i)] : []));

/** HU-6192: the seat a `debate-<seat>` box stands for; null for any other thing. */
export const debateSeatOf = (id) => (id?.startsWith('debate-') ? Number(id.slice('debate-'.length)) : null);

/**
 * The boxes of the things, the stack first while it has `stacked` blocks (it stands before the
 * table); the mailbox last, when `mailbox` says where it stands. HU-6192: the debates of `seats` first of all.
 */
export function thingBoxes(stacked, mailbox = null, n = 1, seats = []) {
  return [...debateBoxes(seats), ...hallBoxes(stacked, mailbox, n)];
}

function hallBoxes(stacked, mailbox, n) {
  const t = releaseAt(n);
  const wall = wallAt(n);
  const things = [
    box('release', [t.x - 1, 0, t.z - 0.8], [t.x + 1, 1.4, t.z + 0.8]),
    box('wall', [wall.x - wall.width / 2, wall.y, wall.z - 0.1], [wall.x + wall.width / 2, wall.y + wall.height, wall.z + 0.1]),
    ...(mailbox ? [mailboxBox(mailbox)] : []),
  ];
  if (!stacked) return things;
  const first = stackSpot(0, n);
  const last = stackSpot(stacked - 1, n);
  const top = stackSpot(Math.min(stacked, STACK.high) - 1, n);
  return [box('stack', [first.x - half, 0, first.z - half], [last.x + half, top.y + half, first.z + half]), ...things];
}

/** The rectangle on screen that holds the projected `points` ({ left, top } in css px). */
export function rectOf(points) {
  const lefts = points.map((p) => p.left);
  const tops = points.map((p) => p.top);
  return { left: Math.min(...lefts), right: Math.max(...lefts), top: Math.min(...tops), bottom: Math.max(...tops) };
}

/** The first thing whose rectangle holds `pointer`; null when none. */
export const thingAt = (pointer, rects) => rects.find(({ rect }) => pointer.left >= rect.left && pointer.left <= rect.right
  && pointer.top >= rect.top && pointer.top <= rect.bottom)?.id ?? null;

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What a thing says: its name, what it holds now and how it goes. */
export function thingTip(id, { cards, release, stacked, letters = [], seats = [], now = Date.now() }) {
  if (id === 'mailbox') return mailTip(letters, now);
  const seat = seats[debateSeatOf(id)];
  if (seat) return [`Debate of ${seat.debate.card}`, `${debateLook(seat.debate).title} · ${seat.lane}`, 'Click to read the whole debate'];
  if (id === 'release') {
    const ready = readyToRelease(cards, release);
    const ids = ready.length ? `: ${ready.map((c) => c.id).join(', ')}` : '';
    return ['Ready to release', `${plural(ready.length, 'card')} done since ${release?.tag ?? 'the start (no release yet)'}${ids}`,
      'The drone takes them when the next release is published.'];
  }
  if (id === 'stack') {
    return ['Finished workshops', `${plural(stacked.length, 'lane')} merged or done, waiting for the release: ${stacked.map((b) => b.label).join(', ')}`,
      'One box per lane; the table holds the cards. The release takes both.'];
  }
  const count = (column) => cards.filter((c) => columnOf(c.status) === column).length;
  return ['Task wall', `${count('todo')} to do · ${count('doing')} in progress · ${count('done')} done`, 'Click to see every task'];
}
