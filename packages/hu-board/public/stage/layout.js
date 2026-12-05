// ADR 0048: where everything stands in the factory hall, in metres. One workshop
// per lane in a row along x at the front; Karajan's pieces wait at their posts
// at the back, the Sentinel on a raised post over the whole hall. No conveyor.
// KJC-TSK-1609 (the maintainer, 2026-11-13): wider, so its seats stand further apart (workers.js);
// KJC-TSK-1612: wider still, for the room each agent's backpack takes.
// KJC-TSK-1826, room for the belt beside the desks.
import { LINE, lineEnds, lineGroups } from './line-layout.js';
import { LOOKOUT, LOOKOUT_PIECES, ROW_POSTS, STATIONS, WORKSHOP } from './hall-sizes.js';

// WORKSHOP and STATIONS live in hall-sizes.js so line-layout.js can use them without an import cycle.
export { LOOKOUT, LOOKOUT_PIECES, ROW_POSTS, STATIONS, WORKSHOP } from './hall-sizes.js';
/** The pieces that wait in the row of posts. */
// KJC-TSK-1869: nor TDD, whose light is now in each workshop.
// KJC-TSK-1875: nor Sonar, whose light is in each workshop too.
// KJC-TSK-1873: nor the Sentinel, the Ledger and the Steward, on the lookout: the STATIONS with a post in the row.
export const POSTS = STATIONS.filter((id) => ROW_POSTS.includes(id));
// KJC-TSK-1827: the posts stand on the line, left of the lanes, the Sentinel's too.
// KJC-TSK-1837: tighter posts (a plinth is 1 m) and a shorter team stretch.
export const POST = { z: LINE.z, spacing: 1.1 };
/** A piece's plinth is 1 m wide before scaling (cast/piece.js). */
export const PLINTH_WIDTH = 1;
/** Pieces and robots are drawn for different shots in the film: these bring them to one smaller height. */
export const SCALE = { piece: 1, crew: 0.5, stand: 0.8 };
// KJC-TSK-1829 (ADR "kj stage en una línea", accepted 2026-11-27): after the lanes, in their own stretches
// of the line, the task wall, then the "Ready to release" table, its version counter and kaWATCHan.
// They move right with the lanes; WALL, RELEASE_TABLE and VERSION_BOARD are their places for one lane.
const stretchOf = (n, id) => lineGroups(n).find((g) => g.id === id);
const WALL_SIZE = { y: 0.3, width: 3.4, height: 2.1 };
/** KJC-TSK-1459 (ADR 0050): the task board wall, centred in the wall's stretch of the line for `n` lanes. */
export const wallAt = (n) => {
  const { from, to } = stretchOf(n, 'wall');
  return { ...WALL_SIZE, x: (from + to) / 2, z: LINE.z };
};
const releaseX = (n, offset) => stretchOf(n, 'release').from + offset;
/** KJC-TSK-1526: the "Ready to release" table, first in its stretch, turned a little to the camera. */
export const releaseAt = (n) => ({ x: releaseX(n, 1.1), z: LINE.z + 0.2, yaw: -0.3 });
/** KJC-TSK-1545: the version counter, on its post right of the table. */
export const versionAt = (n) => ({ x: releaseX(n, 2.6), z: LINE.z - 0.2, yaw: -0.3 });
/**
 * KJC-TSK-1829: kaWATCHan, last in the release stretch.
 * KJC-TSK-1877: at rest it faces the factory, the middle of the workshops' first row
 * (same convention as drone.js facing: atan2 over x, then z).
 */
export const watchAt = (n) => {
  const x = releaseX(n, 3.7);
  const z = LINE.z + 0.3;
  const { from, to } = stretchOf(n, 'lanes');
  return { x, z, yaw: Math.atan2((from + to) / 2 - x, WORKSHOP.z - z) };
};
export const WALL = wallAt(1);
export const RELEASE_TABLE = releaseAt(1);
export const VERSION_BOARD = versionAt(1);
/** Where kj sends its agents in from: the back of the hall, behind the posts. */
export const DOOR = { x: 0, z: -7.5 };

/** The x of the centre of workshop `i` of `n`, the row centred on the hall. */
export const workshopX = (i, n) => (i - (n - 1) / 2) * (WORKSHOP.width + WORKSHOP.gap);

// KJC-TSK-1828 (ADR "kj stage en una línea", accepted 2026-11-27): the workshops go in one row, left to
// right in the lanes' stretch of the line. KJC-TSK-1702 (the maintainer, 2026-11-19, "no quiero baile
// de bloques de trabajo"): a slot keeps its place whatever the number of workshops.
const PITCH = WORKSHOP.width + WORKSHOP.gap;
const lanesGroup = (n) => lineGroups(n).find((g) => g.id === 'lanes');

// KJC-TSK-1842 (the maintainer, 2026-11-28): two workshops wide, rows growing towards the camera.
/** The step between rows of workshops, as the hall had before. */
export const ROW_STEP = WORKSHOP.depth + 2.4;

/** The centre `{x, z}` of slot `i` (of `_n`, which does not move it): column i % 2, row i / 2 towards the camera. */
export const workshopAt = (i, _n) => ({
  x: lanesGroup(1).from + WORKSHOP.gap / 2 + WORKSHOP.width / 2 + (i % 2) * PITCH,
  z: WORKSHOP.z + Math.floor(i / 2) * ROW_STEP,
});

/**
 * KJC-TSK-1628 (the maintainer, 2026-11-14): the aisle in front of a row of workshops, past their
 * name plates and before the next row, where a host walks between the side door and its desk.
 */
export const AISLE_DZ = WORKSHOP.depth / 2 + 1.9;

/** How much deeper than a one-row hall `n` workshops make it: one row step per extra row (KJC-TSK-1842). */
export const hallDepth = (n) => (n >= 1 ? (Math.ceil(n / 2) - 1) * ROW_STEP : 0);
const lineGroup = (id) => lineGroups(1).find((g) => g.id === id);
const pieces = lineGroup('pieces');
const team = lineGroup('team');
const booth = lineGroup('booth');
// KJC-TSK-1873: the raised lookout stands at the left of the pieces' stretch.
const LOOKOUT_X = pieces.from + LOOKOUT.width / 2;
/** KJC-TSK-1873: where the lookout stands, for the scene to place it. */
export const LOOKOUT_SPOT = { x: LOOKOUT_X, z: LINE.z };
/** KJC-TSK-1873: the spot of a piece on the lookout, the Sentinel in the middle. */
export const lookoutAt = (id) => ({
  x: LOOKOUT_X + (LOOKOUT_PIECES.indexOf(id) - 1) * LOOKOUT.spacing,
  z: LINE.z,
  height: LOOKOUT.height,
});
// KJC-TSK-1873: the posts are centred in the rest of the stretch, right of the lookout.
const ROW_CENTRE = (pieces.from + LOOKOUT.width + pieces.to) / 2;
/** The x of each post in ROW_POSTS (KJC-TSK-1850: Solomon's too). */
export const postX = (id) => ROW_CENTRE + (ROW_POSTS.indexOf(id) - (ROW_POSTS.length - 1) / 2) * POST.spacing;
// KJC-TSK-1873: the Sentinel's post is its spot on the lookout, so its watch and its beam start there.
export const SENTINEL_POST = lookoutAt('sentinel');
// The camera's fit stays as it was (the maintainer, 2026-11-28: fit about 45 m at most, drag for the rest).
const MAX_FIT_WIDTH = 45;
/** What the camera fits (KJC-TSK-1861): from the booth to the warehouse's end, 45 m at most; not the lanes' count. */
export const hallWidth = (n) => Math.min(stretchOf(n, 'warehouse').to - stretchOf(n, 'booth').from, MAX_FIT_WIDTH);

/**
 * The x the camera looks at (KJC-TSK-1861): the middle of both rows with the warehouse's wall right of
 * them; the drag's reach is measured from it.
 */
export const viewCentre = (n) => {
  const lanes = stretchOf(n, 'lanes');
  const warehouse = stretchOf(n, 'warehouse');
  return (lanes.from + Math.max(lanes.to, warehouse.to)) / 2;
};

/**
 * KJC-TSK-1592: how far a drag may walk the view over a hall of `n` workshops: its width, and its
 * depth from the door to the front of the last row, with room for that row's nameplates.
 */
// KJC-TSK-1829: the drag reaches the whole line, from the booth to its farthest end (lineEnds).
/** How far the line reaches from x 0 (a lot is centred there), in metres. */
export const lineReach = (n) => {
  const { start, end } = lineEnds(n);
  return Math.max(Math.abs(start), Math.abs(end));
};

/** KJC-TSK-1842: the z the camera's target starts at; the drag walks the view from here. */
export const VIEW_Z = -0.6;

export const hallSpan = (n) => {
  const centre = viewCentre(n);
  const { start, end } = lineEnds(n);
  const half = Math.max(centre - start, end - centre, workshopAt(n - 1, n).x + WORKSHOP.width / 2 - centre);
  // KJC-TSK-1842: the last row's front edge plus the nameplates; the drag reaches it and the door.
  const front = WORKSHOP.z + hallDepth(n) + WORKSHOP.depth / 2 + 1.5;
  // Still wide enough for the reach measured from x 0 (the drag clamps around the view centre).
  return { width: Math.max(hallWidth(n), 2 * half + 0.01, 2 * lineReach(n)), depth: 2 * Math.max(front - VIEW_Z, VIEW_Z - DOOR.z) };
};

/**
 * KJC-BUG-0578: where a factory opened alone stands its mailbox (KJC-TSK-1473), and how small, since
 * here it is seen up close. KJC-TSK-1830: in the middle of its stretch of the line. KJC-TSK-1842: in
 * Karajan's back row (LINE.z), behind the workshops.
 */
export function mailboxSpot(n) {
  const { from, to } = stretchOf(n, 'mailbox');
  return { x: (from + to) / 2, z: LINE.z, scale: 0.55 };
}

/** KJC-TSK-1827: kaRAGan, atril, Karajan and his console, left to right in the team's stretch of the line. */
const teamX = (offset) => team.from + offset;
export const CREW = {
  conductor: { x: teamX(3.5), z: LINE.z, yaw: 0.6 },
  rag: { x: teamX(0.8), z: LINE.z, yaw: 0.5 },
  watch: watchAt(1), // KJC-TSK-1829: its place for one lane; watchAt(n) moves it
};
export const STAND = { x: teamX(2.1), z: LINE.z, yaw: 0.7 };

/**
 * KJC-TSK-1632 (the maintainer, 2026-11-15): the teleport booth the hosts come and go by, beside
 * Karajan; on its left it hid atril (KJC-TSK-1636). KJC-BUG-0603: in Karajan's own row, on its right,
 * halfway to the first post, as tall as a robot and more; `exitZ` is where its way leaves the row,
 * in front of it, so it walks through none of the crew.
 */
export const BOOTH = { x: (booth.from + booth.to) / 2, z: LINE.z, height: 2.2, exitZ: LINE.z + 1.8 };
/** KJC-TSK-1659: Karajan's console, on his right, a little ahead, within his reach. */
export const CONSOLE = { x: CREW.conductor.x + 0.95, z: LINE.z + 0.5 };
/**
 * KJC-TSK-1632: the booth, and `edgeX`, where a host's way turns down past the left edge of the
 * first column of `n` workshops (KJC-TSK-1628), so it crosses none.
 */
export const boothAt = (n) => ({ ...BOOTH, edgeX: Math.min(BOOTH.x, workshopAt(0, n).x - WORKSHOP.width / 2 - 0.8) });
