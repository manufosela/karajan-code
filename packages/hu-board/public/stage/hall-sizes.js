// The sizes both layout.js and line-layout.js need, apart so neither imports the other back.
// KJC-TSK-1878 (the maintainer, 2026-12-05: «Los bloques están demasiado pegados a la linea de muñecos»):
// z 2.5 puts the first row's back edge 2.0 m in front of LINE.z (-1), so the blocks keep 2 m of floor.
export const WORKSHOP = { width: 7.6, depth: 3, gap: 0.4, z: 2.5 };
// KJC-TSK-1860: a lane's name plate on the floor, past its pad; z from the workshop's centre.
const PLATE_WIDTH = WORKSHOP.width * 0.9;
const PLATE_DEPTH = PLATE_WIDTH * (150 / 512);
export const NAMEPLATE = { width: PLATE_WIDTH, depth: PLATE_DEPTH, z: WORKSHOP.depth / 2 + PLATE_DEPTH / 2 };
/** Karajan's pieces, in the film's order (crew.js builds them in it). */
export const STATIONS = ['tdd', 'sentinel', 'review', 'gates', 'sonar', 'ledger', 'steward'];
// KJC-TSK-1850: the row of posts, Solomon's agent figure right after the review; STATIONS keeps the seven pieces.
// KJC-TSK-1869: TDD has no post in the row; each workshop has its own traffic light.
// KJC-TSK-1875: nor Sonar, whose light is in each workshop too.
// KJC-TSK-1873: the Sentinel, the Ledger and the Steward watch from a raised lookout, out of the row.
export const LOOKOUT_PIECES = ['sentinel', 'ledger', 'steward'];
export const LOOKOUT = Object.freeze({ width: 3.3, depth: 1.3, height: 1.8, spacing: 1.1 });
const ROW_PIECES = STATIONS.filter((id) => id !== 'tdd' && id !== 'sonar' && !LOOKOUT_PIECES.includes(id));
const AFTER_REVIEW = ROW_PIECES.indexOf('review') + 1;
export const ROW_POSTS = [...ROW_PIECES.slice(0, AFTER_REVIEW), 'solomon', ...ROW_PIECES.slice(AFTER_REVIEW)];
