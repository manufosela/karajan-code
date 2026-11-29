// The sizes both layout.js and line-layout.js need, apart so neither imports the other back.
export const WORKSHOP = { width: 7.6, depth: 3, gap: 0.4, z: 2.2 };
/** Karajan's pieces, in the film's order (crew.js builds them in it). */
export const STATIONS = ['tdd', 'sentinel', 'review', 'gates', 'sonar', 'ledger', 'steward'];
// KJC-TSK-1850: the row of posts, Solomon's agent figure right after the review; STATIONS keeps the seven pieces.
const AFTER_REVIEW = STATIONS.indexOf('review') + 1;
export const ROW_POSTS = [...STATIONS.slice(0, AFTER_REVIEW), 'solomon', ...STATIONS.slice(AFTER_REVIEW)];
