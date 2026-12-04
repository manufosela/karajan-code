// KJC-TSK-1817 (ADR "kj stage en una línea", accepted 2026-11-27, decided by the maintainer): the hall
// seen from the front, the camera in front.
// KJC-TSK-1842 (decision 4 revised, 2026-11-28): two rows. Behind, Karajan's side (booth, team, pieces,
// wall, release, mailbox); in front, the workshops. Both start at the lanes' left edge. KJC-TSK-1861:
// the warehouse is one wall of fixed size, running in depth, right of everything. Each group is placed from this module.
import { LOOKOUT, ROW_POSTS, WORKSHOP } from './hall-sizes.js';

/** The z the whole line stands on, and the aisle in front of it where robots walk. */
export const LINE = { z: -1, aisleZ: 2.6 };
/** The groups, in the order lineGroups returns them. */
export const LINE_ORDER = ['booth', 'team', 'pieces', 'lanes', 'wall', 'release', 'mailbox', 'warehouse'];

/** Width in metres of each group; the lanes depend on their number, so they are computed. */
const WIDTHS = Object.freeze({
  booth: 2.4, // the teleport booth
  team: 5, // kaRAGan, atril, Karajan and his console
  pieces: LOOKOUT.width + ROW_POSTS.length * 1.1, // KJC-TSK-1873: the lookout, then a post each, Solomon's too (KJC-TSK-1850)
  wall: 3.6, // its board is 3.4
  release: 4.3, // table, counter, kaWATCHan
  mailbox: 1.4,
  warehouse: 2.4, // KJC-TSK-1861: the wall of the latest stored lanes, one slab wide
});
/** The gap between groups, in metres. */
// KJC-TSK-1842 (the maintainer, 2026-11-28: "no quiero huecos"): no gap between groups.
const GAP = 0;

// KJC-TSK-1842: the workshops are two wide at most; more lanes grow in rows towards the camera.
const widthOf = (id, lanes) => (id === 'lanes' ? Math.min(lanes, 2) * (WORKSHOP.width + WORKSHOP.gap) : WIDTHS[id]);

/** Where the lanes start: the left edge of the hall's first column of four workshops, centred on x = 0. */
const LANES_FROM = -2 * (WORKSHOP.width + WORKSHOP.gap);

/** Karajan's row, behind the workshops, left to right. */
const BACK_ROW = ['booth', 'team', 'pieces', 'wall', 'release', 'mailbox'];

/** The groups in LINE_ORDER: [{ id, from, to }]. Both rows start at the lanes' left edge; a factory shows at least one lane. */
export function lineGroups(n) {
  const lanes = Math.max(1, Math.floor(n));
  const spans = { lanes: { from: LANES_FROM, to: LANES_FROM + widthOf('lanes', lanes) } };
  let edge = LANES_FROM;
  for (const id of BACK_ROW) {
    spans[id] = { from: edge, to: edge + widthOf(id, lanes) };
    edge = spans[id].to + GAP;
  }
  const { to } = spans.mailbox; // KJC-TSK-1861: right after the back row, so it hides nothing
  spans.warehouse = { from: to, to: to + widthOf('warehouse', lanes) };
  return LINE_ORDER.map((id) => ({ id, ...spans[id] }));
}

/** The line's two ends: the booth's start and the farthest end of all the groups (KJC-TSK-1857). */
export const lineEnds = (n) => {
  const groups = lineGroups(n);
  return { start: groups[0].from, end: Math.max(...groups.map((g) => g.to)) };
};

export const lineWidth = (n) => {
  const { start, end } = lineEnds(n);
  return end - start;
};

export const lineCentre = (n) => {
  const { start, end } = lineEnds(n);
  return (start + end) / 2;
};
