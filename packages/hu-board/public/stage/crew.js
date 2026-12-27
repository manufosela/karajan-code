// ADR 0047, 0048: who works the factory hall. The film's seven pieces wait at
// their posts at the back; Karajan, kaRAGan and kaWATCHan at the ends of the
// row, with atril by kaRAGan. Nothing here moves on its own.
import * as THREE from 'three';
import { CREW, LOOKOUT_PIECES, LOOKOUT_SPOT, POST, ROW_POSTS, SCALE, STAND, STATIONS, lookoutAt, postX } from './layout.js';
import { createLookout } from './lookout.js'; // KJC-TSK-1873
import { robotFor } from './agents-floor.js';
import { rowAgents } from './row-agents.js';
import { makeRobot } from './robot-maker.js';
import { createPiece } from './cast/piece.js';
import { createStand } from './cast/stand.js';
import { mergeStand } from './stand-merge.js';
import { createCostumedPiece } from './costumed-piece.js';
import { createTrafficLightPost } from './traffic-light-post.js';
import { createSonarLight } from './sonar-light.js';
import { castLargeShadows } from './shadow-casters.js';
import { costumeOfPiece } from './piece-costumes.js';
import { plinthTint } from './drone-tint.js';
import { tddBody } from './cast/pieces/tdd.js';
import { sentinelBody } from './cast/pieces/sentinel.js';
import { reviewBody } from './cast/pieces/review.js';
import { gatesBody } from './cast/pieces/gates.js';
import { sonarBody } from './cast/pieces/sonar.js';
import { ledgerBody } from './cast/pieces/ledger.js';
import { stewardBody } from './cast/pieces/steward.js';

// The film's seven pieces, in the order of layout.js.
export const LOOKS = { // KJC-TSK-1618: the legend's portraits build them too
  tdd: ['TDD', 'tool', tddBody], sentinel: ['Sentinel', 'method', sentinelBody],
  review: ['AI review', 'method', reviewBody], gates: ['Git gates', 'method', gatesBody],
  sonar: ['SonarQube', 'tool', sonarBody], ledger: ['Ledger', 'method', ledgerBody],
  steward: ['Steward', 'method', stewardBody],
};
// The film's accents: Karajan green, kaRAGan amber, kaWATCHan blue.
export const RAGAN_ACCENT = 0xf0b429; // KJC-TSK-1522: its laptop too
export const ROBOTS = [
  ['conductor', { accent: 0x34e07f, bow: 0xeef1f6, name: 'Karajan Code' }],
  ['rag', { accent: RAGAN_ACCENT, name: 'kaRAGan' }],
  ['watch', { accent: 0x4fb3e8, name: 'kaWATCHan' }],
];

/** KJC-TSK-1815: piece `id`, Karajan's robot in costume when it wears one, else its own figure; KJC-TSK-1854: TDD is a traffic light post. */
export function pieceFor(id, index) {
  if (id === 'tdd') return createTrafficLightPost();
  // KJC-TSK-1875: Sonar's portrait is a workshop's Sonar light, as TDD's is its traffic light.
  if (id === 'sonar') return { group: createSonarLight().group, setLight: () => {} };
  const costume = costumeOfPiece(id);
  if (costume) return createCostumedPiece(id, costume);
  const [name, kind, body] = LOOKS[id];
  return createPiece(index, name, { kind, body, tint: plinthTint(id) });
}

const place = (object, { x, z, yaw = 0 }, scale) => {
  object.position.set(x, 0, z);
  object.rotation.y = yaw;
  object.scale.setScalar(scale);
  castLargeShadows(object);
};

/**
 * KJC-TSK-1850: a post an agent figure stands at, not one of Karajan's pieces. Its group moves and
 * copies like a piece's (live.js); nobody lights it, so setLight does nothing.
 */
const agentPost = (id) => {
  const group = new THREE.Group();
  place(group, { x: postX(id), z: POST.z }, SCALE.piece);
  return { group, setLight: () => {} };
};

/** KJC-TSK-1850: puts at each agent post the figure of the agent the panel names there, rebuilt when it changes. */
function rowAgentsAt(posts) {
  const shown = new Map();
  return (panel) => {
    const wanted = rowAgents(panel);
    for (const [id, post] of Object.entries(posts)) {
      const want = wanted[id];
      post.agent = want?.agent ?? null; // HU-6192: the debate's Solomon dresses for this agent
      if (shown.get(id)?.agent === want?.agent) continue;
      if (shown.has(id)) post.group.remove(shown.get(id).root);
      shown.delete(id);
      post.version = (post.version ?? 0) + 1; // KJC-TSK-1850: live.js re-clones its copies when this changes
      if (!want) continue;
      // Facing the camera, at the crew's scale robotFor gives it.
      const { root } = robotFor(want, null);
      root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      post.group.add(root);
      shown.set(id, { agent: want.agent, root });
    }
  };
}

/** Puts the crew and the stations on the floor; returns both by id, every station at rest. */
export function populate(scene) {
  const crew = Object.fromEntries(ROBOTS.map(([id, look]) => {
    const robot = makeRobot(look);
    place(robot.root, CREW[id], SCALE.crew);
    return [id, robot];
  }));
  const stand = createStand('atril', [['atril', 'skills'], ...STATIONS.map((id) => [LOOKS[id][0], 'skill'])]);
  mergeStand(stand); // KJC-TSK-1976: before place, so the shadows are judged on what is drawn
  place(stand.group, STAND, SCALE.stand);
  // KJC-TSK-1850: the review post is the reviewer's agent figure; Solomon's stands right after it.
  const posts = { review: agentPost('review'), solomon: agentPost('solomon') };
  // KJC-TSK-1869: only the pieces with a post in the row (TDD's light is in each workshop) or on the lookout (KJC-TSK-1873).
  const pieces = Object.fromEntries(STATIONS.filter((id) => ROW_POSTS.includes(id) || LOOKOUT_PIECES.includes(id)).map((id) => {
    if (posts[id]) return [id, posts[id]];
    const piece = pieceFor(id, STATIONS.indexOf(id));
    // ADR 0048: each piece waits at its post; KJC-TSK-1873: the Sentinel, the Ledger and the Steward on the lookout.
    if (LOOKOUT_PIECES.includes(id)) {
      const spot = lookoutAt(id);
      place(piece.group, spot, SCALE.piece);
      piece.group.position.y = spot.height;
    } else place(piece.group, { x: postX(id), z: POST.z }, SCALE.piece);
    piece.setLight(0);
    return [id, piece];
  }));
  // KJC-TSK-1873: the raised lookout itself, at its spot on the line.
  const lookout = createLookout();
  lookout.position.set(LOOKOUT_SPOT.x, 0, LOOKOUT_SPOT.z);
  scene.add(lookout, stand.group, posts.solomon.group, ...Object.values(crew).map((r) => r.root), ...Object.values(pieces).map((p) => p.group));
  return { crew, pieces, stand, showRowAgents: rowAgentsAt(posts), rowPosts: posts };
}
