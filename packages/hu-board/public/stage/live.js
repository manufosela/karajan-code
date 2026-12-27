// KJC-TSK-1399, 1433 (ADR 0048): the factory live. Each real event moves the
// last state of its piece and, through the director (bursts folded), flashes
// the piece that handles it, marked with the burst count. Nothing else moves
// unless an agent really starts or ends its work.
import { motionOf } from './frame-pace.js';
import { createDirector, cueLevel, cueFor, cueMayLight } from './director.js';
import { restState, withEvent } from './rest.js';
import { createAgentsFloor, typeOn } from './agents-floor.js';
import { RAGAN_ACCENT } from './crew.js';
import { WALL_DRONE_TRIP_MS, awaitingPickup, droneTrips, tripFor, wallDroneAt } from './wall-drone.js';
import { createWallDrone } from './wall-drone-mesh.js';
import { beamAt } from './sentinel-beam.js';
import { createSentinelBeam } from './sentinel-beam-mesh.js';
import { lookoutBeamAt, withLookoutBeam } from './lookout-beams.js'; // KJC-TSK-1874
import { createPlumbersFloor } from './plumbers-floor.js';
import { createCoffeeFloor } from './coffee-floor.js';
import { createDebateFloor } from './debate-floor.js';
import { seatDebates, shownDebates } from './debate.js';
import { createFloater } from './floating.js';
import { createBenchNotes } from './bench-notes.js';
import { noteSpotOf } from './bench-notes-layout.js';
import { atHome, freshCards } from './cards.js';
import { closedCards, deskSigns } from './desk-signs.js';
import { turnAt, turnFrom } from './workers.js';
import { blinkAt, placeDenial, sentinelAt, withWatch } from './sentinel-watch.js';
import { marksAt, withMark } from './marks.js';
import { raganAt, withIndex, withRag } from './ragan.js';
import { buttonAt, conductorAt, withBeat } from './conductor.js';
import { avoidance } from './avoid.js';
import { PIECE_WALK_MS, gestureAt, withVisit } from './piece-visit.js';
import { DRONE_TINT } from './drone-tint.js';
import { reviewsAt, withReviews } from './review-crew.js';
import { rowBusy } from './row-agents.js';
import { LOOKOUT, LOOKOUT_PIECES, POST, WORKSHOP, boothAt, lookoutAt, postX } from './layout.js';
import { tagAt } from './screen.js';
import { newRelease, readyToRelease, versionLine } from './release.js';
import { counterRelease, droneAt, releaseFlight, tableCards, watcherAt } from './drone.js';
import { createDrone } from './drone-mesh.js';
import { laneStatuses, statusLine } from './lane-status.js';
import { allLetters, lettersOf, mailboxOf, mailTotal, withLetters, withMail } from './mail.js';
import { goneLanes, staleEnds } from './resync.js';
import { finishedLanes, foldedNow, stackOf } from './finished-stack.js';
import { createStack } from './stack-mesh.js';
import { activityOf, rackSpot, shelfNow, storedNow } from './warehouse.js';
import { createRack } from './warehouse-rack.js';
import { laneLamps, laneSonarLamps } from './traffic-light.js';
import { Vector3 } from 'three';

// The marks stack over the workshop so two of one lane never sit on each other (tagAt adds OVER_PIECE).
// Over the robots' own labels, which sit just above their helmets.
// The gates' one sits just over their bar (0.9 m), which tagAt's lift would otherwise overshoot.
// KJC-TSK-1582: the other marks of a lane stack on screen, a row each, so they never overlap
// whatever the camera's distance.
const MARK_Y = { gates: -0.5 };
const MARK_BASE_Y = 1.4;
// KJC-TSK-1588: a desk's sign, just over the card on it and under the workshop's marks.
const DESK_SIGN_Y = -0.4;
const GATES_DX = WORKSHOP.width / 2 - 0.9; // as hall.js places them

const DARK = { gold: 0, red: 0 };
const OVER_PIECE = 1.6;

/** A label over a point of the factory (KJC-TSK-1447: from wherever the factory is mounted). */
const overPiece = (text, position, camera, origin, className) =>
  tagAt(text, position.clone().setY(position.y + OVER_PIECE), camera, { className, origin });

export function createLive({ scene, pieces, crew, camera, stand, hall, wall, releaseTable, versionBoard, refit, origin, rowPosts }, { state: initial, tell, counts, avatar = null, warehouse = true, still = false }) {
  let state = initial;
  let turn = null; // KJC-TSK-1428: the atril skills an agent just started with
  let watch = {}; // KJC-TSK-1436: the lane the Sentinel looks at and the denial it answers
  let marks = []; // KJC-TSK-1437: what the roles just did, by lane
  let rag = null; // KJC-TSK-1438: the answer kaRAGan is taking, and where
  let index = null; // KJC-TSK-1522: the reindex kaRAGan types at
  let beat = null; // KJC-TSK-1490: the act of the method Karajan answers
  let pressed = null; // KJC-TSK-1659: when Karajan last pressed the booth's button (someone came in)
  let visits = {}; // KJC-TSK-1517: the pieces out at a workshop, by piece
  let lookoutBeams = {}; // KJC-TSK-1874: the Ledger's and the Steward's beams from the lookout, by piece
  let reviews = {}; // KJC-TSK-1595: the AI review pieces out, by lane
  let gatesLit = new Set();
  let seats = [null, null]; // HU-6189: the debates shown, each in its seat
  let box = mailboxOf(initial.lanes ?? []); // KJC-TSK-1540: pending handoffs by lane
  let letters = lettersOf(initial.lanes ?? []); // KJC-TSK-1638: and what each one asks
  /** KJC-TSK-1540: dims each lane that is not working and says why on its nameplate. */
  let statuses = new Map(); // KJC-TSK-1588: each lane's status, for the signs over the desks
  // KJC-TSK-1623: the finished lanes, folded out of the row into the stack by the release table.
  let folded = new Set();
  let foldSince = null; // KJC-BUG-0633: since when each lane is finished; null while the stage opens
  const stack = createStack(scene);
  let stacked = []; // the blocks the stack shows now
  // KJC-TSK-1704: the idle lanes in the warehouse; its clock is null while it opens.
  let stored = new Set();
  let storeSince = null;
  let shelf = []; // KJC-TSK-1858: the latest of them, by their slot on the wall
  const storedAt = new Map(); // KJC-TSK-1858: when each one stored with the stage open went in
  const rack = createRack(scene);
  const shelve = () => {
    const active = activityOf(state, [...stored]);
    const at = (lane) => Math.max(active(lane), storedAt.get(lane) ?? 0);
    shelf = shelfNow(shelf, stored, at);
    rack.show(shelf);
  };
  /** KJC-TSK-1705: where a stored lane's slab stands, for the drone;KJC-TSK-1858: slot 0 if it is not on the wall. */
  const slabOf = (lane) => rackSpot(Math.max(0, shelf.indexOf(lane)));
  /** A stored lane with activity of its own comes back (from its slab); its idle clock starts again. */
  const unstore = (lane) => {
    const from = slabOf(lane);
    stored.delete(lane);
    storeSince?.delete(lane);
    shelve();
    return from;
  };
  /** Idle lanes (no agent, no pipeline running) go, busy ones come back; never on the map, no room. */
  const store = () => {
    if (!warehouse) return false;
    const busy = new Set([...floor.working().map((w) => w.lane ?? 'main'), ...(state.lanes ?? []).filter((l) => l.pipeline === 'running').map((l) => l.lane)]);
    const held = storedNow([...new Set([...hall.names(), ...stored])], busy, stored, storeSince, performance.now());
    const instant = storeSince === null; // while the stage opens they leave the hall at once
    const leaving = [...held.store].filter((lane) => !stored.has(lane));
    const back = [...stored].filter((lane) => !held.store.has(lane));
    const slabs = new Map(back.map((lane) => [lane, slabOf(lane)]));
    ({ store: stored, since: storeSince } = held);
    if (!instant) for (const lane of leaving) storedAt.set(lane, Date.now());
    shelve();
    // KJC-TSK-1705: the drone carries each one between its slab and its slot.
    const away = leaving.map((lane) => hall.remove(lane, { instant, to: slabOf(lane) }));
    // KJC-BUG-0644: on opening the busy workshops close up, or they stay rows ahead, out of view.
    if (instant) hall.pack();
    return [...away, ...back.map((lane) => hall.ensure(lane, { from: slabs.get(lane) }))].some(Boolean);
  };
  const showStatuses = () => {
    if (store()) refit({ glide: true });
    // KJC-BUG-0581: with the robots the floor has at work, so a sign never denies one that types.
    const all = laneStatuses([...new Set([...hall.names(), ...folded])], state, box, floor.working());
    // KJC-BUG-0633: only once finished for a while, so a host stepping out between turns folds nothing.
    const held = foldedNow(new Set(finishedLanes(all)), folded, foldSince, performance.now());
    foldSince = held.since;
    const finished = held.fold;
    // A lane that finished leaves the row; one that works again comes back to it.
    const moved = [...finished].map((lane) => hall.remove(lane)).concat([...folded].filter((lane) => !finished.has(lane)).map((lane) => hall.ensure(lane)));
    folded = finished;
    if (moved.some(Boolean)) refit({ glide: true }); // KJC-TSK-1655: the camera glides, no jump
    statuses = new Map([...all].filter(([lane]) => !finished.has(lane)));
    for (const [lane, status] of statuses) hall.showStatus(lane, statusLine(status), status.state);
    // KJC-TSK-1639: and its open pull request's pipeline on its belt.
    const pipelines = new Map((state.lanes ?? []).map(({ lane, pipeline }) => [lane, pipeline ?? null]));
    for (const lane of hall.names()) hall.showPipeline(lane, pipelines.get(lane) ?? null);
    seats = seatDebates(seats, shownDebates(state.lanes, state.cards)); // HU-6189
    debates.update(seats, performance.now());
    // KJC-TSK-1642: and a plumber to each workshop whose pipeline failed.
    // KJC-TSK-1659: a plumber called teleports in: Karajan presses the booth's button.
    if (plumbers.update(new Map(hall.names().map((lane) => [lane, pipelines.get(lane) ?? null])), performance.now())) pressed = performance.now();
  };
  /** KJC-TSK-1588: over each desk whose card waits with no agent, what it waits for. */
  const showSigns = () => deskSigns(statuses, atHome(state.cards ?? [], hall.names())).map(({ lane, text, tone }) =>
    overPiece(text, new Vector3(hall.xOf(lane), DESK_SIGN_Y, hall.zOf(lane) + 0.4), camera, origin, `stage-desk stage-desk-${tone}`));
  const director = createDirector();
  const working = (initial.lanes ?? []).map((l) => ({ lane: l.lane, working: l.working }));
  // KJC-TSK-1569 (ADR 0056): the own robots wear this person's avatar. KJC-TSK-2037: with `still`
  // (reduced motion) they turn and gesture at once, as only events draw a frame.
  const floor = createAgentsFloor({ scene, camera, xOf: hall.xOf, zOf: hall.zOf, origin, avatar, doorOf: () => boothAt(hall.count()), still }, working, performance.now());
  const wallDrone = createWallDrone(scene); // KJC-TSK-1832: the one drone that carries the cards
  const sentinelBeam = createSentinelBeam(scene); // KJC-TSK-1843: its watch beam on the host it checks
  const lookoutMeshes = { ledger: createSentinelBeam(scene), steward: createSentinelBeam(scene) }; // KJC-TSK-1874
  let errands = []; // the card trips, in the order they came
  const sendDrone = (event, now) => {
    const trip = tripFor(event, now);
    if (trip) errands = [...errands, trip];
  };
  const ragFloater = createFloater({ still }); // HU-6094: kaRAGan and kaWATCHan glide and turn gently
  const watchFloater = createFloater({ still });
  const plumbers = createPlumbersFloor(scene, { still }); // KJC-TSK-1642: the ones that fix a failed pipeline
  const coffee = createCoffeeFloor(scene, { still }); // KJC-TSK-1663: the cart that serves a waiting host
  const debates = createDebateFloor(scene, { still, judgeOf: () => rowPosts?.solomon.agent ?? null }); // HU-6189; HU-6192: the judge in its agent's colour
  floor.cups(coffee.holds); // and the cup that host holds
  const benchNotes = createBenchNotes(scene); // KJC-TSK-1462: and the cards over the benches
  let flight = null; // KJC-TSK-1547: the release the drone is taking away, if one is
  const drone = createDrone(scene);
  let droneOut = false; // KJC-TSK-2035: the release's drone is off its pad, on the last frame
  let wallDroneOut = false; // and the wall drone is on a trip
  /** Every station back to its last real state; returns that state. */
  const settle = () => {
    const rest = restState(state, Date.now());
    for (const [id, piece] of Object.entries(pieces)) piece.setLight((rest.lights[id] ?? DARK).gold, (rest.lights[id] ?? DARK).red, (rest.lights[id] ?? DARK).amber ?? 0);
    // KJC-TSK-1868: each workshop's TDD light, from its own lane's tests.
    for (const [lane, lamp] of Object.entries(laneLamps(state.lanes, Date.now()))) hall.lightTdd(lane, lamp);
    // KJC-TSK-1872: and its Sonar light, from its own lane's scan.
    for (const [lane, lamp] of Object.entries(laneSonarLamps(state.lanes, Date.now()))) hall.lightSonar(lane, lamp, performance.now());
    wall.show(state.cards); // KJC-TSK-1459: repainted only when a card moved
    // KJC-TSK-1526: the cards done since the last release, piled on their table; KJC-TSK-1547:
    // the old pile stays until the drone takes it, and the counter until kaWATCHan switches it.
    const now = performance.now();
    const onTable = tableCards(flight, now, readyToRelease(state.cards ?? [], state.release));
    releaseTable.show(onTable, onTable === flight?.cards ? flight.before : state.release);
    versionBoard?.show(versionLine(counterRelease(flight, now, state.release))); // KJC-TSK-1545
    return rest;
  };
  /** KJC-TSK-1547: the drone flies the old pile away and kaWATCHan walks to the counter and back. */
  const flyRelease = (now) => {
    const n = hall.count();
    for (const thing of [wall, releaseTable, versionBoard]) thing?.place(n); // KJC-TSK-1829: they follow the lanes
    const flying = droneAt(flight, now, n);
    droneOut = flying !== null;
    drone.show(flying, now);
    const pose = watcherAt(flight, now, n);
    crew.watch.root.position.set(pose.x, 0, pose.z);
    watchFloater.draw(crew.watch, { yaw: pose.yaw, doing: 'watch', moving: pose.walking }, now);
  };
  /**
   * KJC-TSK-1437: verdicts, commits and seals show on the workshop of their lane,
   * and a commit lights that workshop's gates. Returns the marks' labels.
   */
  const showMarks = (now) => {
    for (const lane of gatesLit) hall.lightGates(lane, 'approve', 0);
    gatesLit = new Set();
    // KJC-TSK-1711: one mark at a time (marks.js queues them), so none stacks over another.
    return marksAt(marks, now).map((mark) => {
      // The gates' mark sits over the gates themselves, at the back corner of the workshop.
      const atGates = mark.kind === 'gates';
      if (atGates) { hall.lightGates(mark.lane, mark.tone, mark.level); gatesLit.add(mark.lane); }
      const over = new Vector3(hall.xOf(mark.lane) + (atGates ? GATES_DX : 0), MARK_Y[mark.kind] ?? MARK_BASE_Y, hall.zOf(mark.lane) - (atGates ? WORKSHOP.depth / 2 : 0));
      const tag = overPiece(mark.text, over, camera, origin, `stage-mark stage-mark-${mark.tone}`);
      tag.style.opacity = String(mark.level); // it fades as it ages
      return tag;
    });
  };
  /** KJC-TSK-1438: kaRAGan takes the RAG's answer to the lane that asked, and comes back. */
  let raganBody = null; // KJC-TSK-1660: where kaRAGan stood on the last frame
  const moveRagan = (now, others) => {
    const at = raganAt(rag, now, hall.xOf, hall.zOf, index);
    // KJC-TSK-1660: it steps aside from everyone else on the floor too.
    const [step] = avoidance([at], others);
    const pose = { ...at, x: at.x + step.dx, z: at.z + step.dz };
    raganBody = { x: pose.x, z: pose.z, yaw: pose.yaw, walking: Boolean(pose.walking), size: pose.size, atPost: !pose.away };
    crew.rag.root.position.set(pose.x, 0, pose.z);
    // KJC-TSK-1522: at a reindexing lane it types on its laptop, in its amber. HU-6094: it says what it
    // wants (`wish`) and its floater draws the settled pose once.
    const wish = { yaw: pose.yaw, L: [0, 0], R: [0, 0], doing: pose.typing ? 'type' : 'wait' };
    typeOn(crew.rag, { typing: Boolean(pose.typing), elapsed: now - (pose.since ?? now), yaw: pose.yaw, accent: RAGAN_ACCENT, wish });
    ragFloater.draw(crew.rag, { ...wish, moving: Boolean(pose.walking) }, now);
    // KJC-BUG-0616: out of its post, its name over it, so no one takes it for another agent.
    return pose.away ? [overPiece('kaRAGan', crew.rag.root.position.clone().setY(0.6), camera, origin, 'stage-worker')] : [];
  };
  /** KJC-TSK-1490: Karajan turns to the lane the method just acted on and conducts it, or stops it. */
  const conduct = (now) => {
    // KJC-TSK-1659: a press at the booth's console goes before a beat; its button lights with it.
    const pose = conductorAt(beat, now, hall.xOf, hall.zOf, pressed);
    hall.lightConsole(buttonAt(pressed, now));
    crew.conductor.root.rotation.y = pose.yaw;
    crew.conductor.pose('L', ...pose.L);
    crew.conductor.pose('R', ...pose.R);
  };
  /**
   * Sets a piece's `group` at its pose at `now`; returns the name tag of the agent it works for.
   * KJC-TSK-1583: at the workshop it leans over the box, then hops (approve) or shakes its head (refuse).
   */
  const place = (group, pose, act, by, now) => {
    const hop = act?.kind === 'approve' ? 0.25 * Math.sin(Math.PI * act.k) : 0;
    // KJC-TSK-1873: a pose may stand raised (the lookout); its bob and hop go on top.
    group.position.set(pose.x, (pose.y ?? 0) + (pose.walking ? 0.08 * Math.abs(Math.sin(now / 110)) : 0) + hop, pose.z);
    group.rotation.y = pose.yaw + (act?.kind === 'refuse' ? 0.5 * Math.sin(6 * Math.PI * act.k) * (1 - act.k) : 0);
    group.rotation.x = act?.kind === 'inspect' ? 0.18 + 0.06 * Math.sin(2 * Math.PI * act.k) : 0;
    return pose.away && by ? [overPiece(by, group.position, camera, origin, 'stage-worker')] : [];
  };
  /**
   * KJC-TSK-1517, 1524: each piece of the method acts on a workshop; KJC-TSK-1818: it stays on its post
   * and gestures from there; KJC-TSK-1854: TDD's traffic light never gets a visit.
   * KJC-TSK-1595: AI review goes out as one copy per review (moveReviews).
   */
  // KJC-TSK-1869: a tint with no piece (TDD) is skipped.
  // KJC-TSK-1873: a lookout piece's home is its spot up on the lookout; the others, their post in the row.
  const homeOf = (id) => (LOOKOUT_PIECES.includes(id) ? { ...lookoutAt(id), y: LOOKOUT.height } : { x: postX(id), z: POST.z });
  const movePieces = (now) => Object.keys(DRONE_TINT).filter((id) => pieces[id]).flatMap((id) => {
    const home = homeOf(id);
    return place(pieces[id].group, { ...home, yaw: 0, walking: false, away: false }, gestureAt(visits[id], now), null, now);
  });
  /**
   * KJC-TSK-1595 (the maintainer, 2026-11-13): one AI review piece of colour per review under way,
   * at its agent's side; meanwhile the post keeps a see-through ghost of the piece in its place.
   * The copies share the piece's materials, so its lights reach them; the ghost has its own.
   */
  const copies = new Map();
  let ghost = null;
  let builtWith = 0;
  const seeThrough = (material) => Object.assign(material.clone(), { transparent: true, opacity: 0.25, depthWrite: false });
  const ghostOf = (group) => {
    const copy = group.clone();
    copy.traverse((o) => { if (o.material) o.material = Array.isArray(o.material) ? o.material.map(seeThrough) : seeThrough(o.material); });
    scene.add(copy);
    return copy;
  };
  const moveReviews = (now, busy) => {
    const real = pieces.review.group;
    // KJC-TSK-1850: the review figure was replaced, so the ghost and the copies are cloned again.
    const version = pieces.review.version ?? 0;
    if (version !== builtWith) {
      if (ghost) scene.remove(ghost);
      ghost = null;
      for (const copy of copies.values()) scene.remove(copy);
      copies.clear();
      builtWith = version;
    }
    const { pieces: out, ghost: away } = reviewsAt(reviews, now, { x: postX('review'), z: POST.z }, hall.xOf, hall.zOf);
    if (away && !ghost) ghost = ghostOf(real);
    if (ghost) ghost.visible = away;
    real.visible = !away && !busy.has('review'); // KJC-TSK-1852: one figure per agent at a time
    const lanes = new Set(out.map((p) => p.lane));
    for (const [lane, copy] of copies) if (!lanes.has(lane)) { scene.remove(copy); copies.delete(lane); }
    return out.flatMap(({ lane, by, pose, act }) => {
      if (!copies.has(lane)) {
        const copy = real.clone();
        copy.visible = true;
        scene.add(copy);
        copies.set(lane, copy);
      }
      return place(copies.get(lane), pose, act, by, now);
    });
  };
  // KJC-TSK-1528: a review already going on when the stage opens has the AI review piece at it.
  for (const { lane, working: at } of working) {
    for (const w of at ?? []) reviews = withReviews(reviews, { type: 'agent-activity', role: w.role, agent: w.agent, phase: 'start', lane }, performance.now() - PIECE_WALK_MS);
  }
  showStatuses();
  const api = {
    settle,
    /** KJC-BUG-0578: how many handoffs wait for the human in this factory. */
    pending: () => mailTotal(box),
    /** KJC-TSK-1570: the own robots, built again in a newly saved avatar. */
    setAvatar: (next) => floor.setAvatar(next),
    /** KJC-TSK-1600: the pointer on screen (css px), whose robot shows its full label; null once it leaves. */
    point: (at) => floor.point(at),
    /**
     * KJC-BUG-0557: checks the scene against the board's state now (`server`, as acrossLanes
     * gives it). A lane the board no longer lists goes, once no robot works in it (so the
     * robots that leave walk out of their own workshop first); then everyone the board no
     * longer sees at work walks out, as if their end had come.
     */
    resync(server, now) {
      const gone = goneLanes(hall.names(), server.lanes ?? [], state.working ?? []);
      if (gone.map((lane) => hall.remove(lane)).some(Boolean)) refit({ glide: true });
      for (const end of staleEnds(state.working ?? [], server.working ?? [], new Date().toISOString())) api.push(end, now);
      // KJC-TSK-1699: a host inside a long tool, as the board sees it, says so over its robot.
      floor.longRuns(server.working ?? []);
      // The branch facts and notes the statuses read, as the board sees them now; and
      // KJC-TSK-1545: a new release takes the pile off the table and changes the counter.
      const released = newRelease(state.release, server.release);
      // KJC-TSK-1547: only a release seen while the stage is open has a pile to fly away.
      if (released && state.release) flight = releaseFlight(state.release, server.release, readyToRelease(state.cards ?? [], state.release), now);
      // KJC-TSK-1587: a card the board closed (its merge leaves no line) leaves its desk.
      const held = state.cards ?? [];
      const cards = freshCards(held, server.cards ?? []);
      // KJC-TSK-1588: and a robot takes it from its desk to the wall's Done column.
      const at = new Date().toISOString();
      for (const closed of closedCards(atHome(held, hall.names()), atHome(cards, hall.names()))) sendDrone({ ...closed, at }, now);
      state = { ...state, cards, lanes: server.lanes ?? state.lanes, ...(released ? { release: server.release } : {}) };
      if (released || cards !== held) tell(settle().ordered);
      showStatuses();
    },
    /** KJC-TSK-1460: the factory's cards as they are now (the map counts the ones in progress). */
    cards: () => state.cards ?? [],
    /** KJC-TSK-1625: what the hall's things hold now, for their tooltips. */
    /** KJC-TSK-1836: the visible AI review copies, for the pointer's figure boxes. */
    reviewFigures: () => [...copies.values()],
    things: () => ({ cards: state.cards ?? [], release: state.release ?? null, stacked, letters: allLetters(letters), seats }), // HU-6192: and the debates' seats
    /** Takes one stream event at `now` (performance clock, ms). */
    push(raw, now) {
      // KJC-BUG-0620: a denial goes to the lane where the robot of the session it stopped is seen.
      const event = placeDenial(raw, floor.working());
      const mail = withMail(box, event);
      if (mail !== box) { box = mail; showStatuses(); }
      letters = withLetters(letters, event);
      const next = withEvent(state, event);
      if (next === state) return; // not a stage event
      state = next;
      // A lane seen for the first time gets its workshop (KJC-TSK-1433).
      // KJC-TSK-1623: a folded lane comes back only when its status says it works again.
      // KJC-TSK-1704: one stored in the warehouse comes back to the hall with any activity of its own.
      // KJC-TSK-1705: the drone brings it from its slab.
      const from = event.lane && stored.has(event.lane) ? unstore(event.lane) : undefined;
      if (event.lane && !folded.has(event.lane) && hall.ensure(event.lane, { from })) refit({ glide: true });
      // An agent at work flashes no piece (KJC-TSK-1430): its robot walks in or out instead.
      if (cueFor(event)) director.push(event, now);
      // KJC-TSK-1659: a host that comes in teleports in at the booth: Karajan presses its button.
      const hostsBefore = floor.working().filter((w) => w.role === 'host').length;
      floor.push(event, now);
      if (floor.working().filter((w) => w.role === 'host').length > hostsBefore) pressed = now;
      showStatuses(); // KJC-BUG-0581: once the floor has its robots where this event puts them
      sendDrone(event, now); // KJC-TSK-1832: the wall drone takes every card errand
      // KJC-TSK-1596: once the agent stands before atril.
      if (event.type === 'agent-activity' && event.phase === 'start' && event.skills?.length) turn = { at: turnFrom(event, now), skills: event.skills };
      watch = withWatch(watch, event, now);
      marks = withMark(marks, event, now);
      rag = withRag(rag, event, now, index); // KJC-TSK-1630: before the answer ends its query
      index = withIndex(index, event, now);
      beat = withBeat(beat, event, now);
      visits = withVisit(visits, event, now);
      lookoutBeams = withLookoutBeam(lookoutBeams, event, now); // KJC-TSK-1874
      reviews = withReviews(reviews, event, now); // KJC-TSK-1595
      tell(settle().ordered); // KJC-TSK-1608: top down, the newest first
    },
    /** KJC-TSK-2035: how the factory moved on the last frame drawn, for the pacer. */
    motion() {
      const bodies = [...floor.bodies(), ...plumbers.bodies(), ...coffee.bodies(), ...debates.bodies(), ...(raganBody ? [raganBody] : [])];
      return motionOf({ bodies, flying: droneOut || wallDroneOut });
    },
    /** Flashes the pieces that handled a real event just now. */
    frame(now) {
      const { lights } = settle();
      const tags = [];
      // KJC-TSK-1436: the Sentinel watches the lane it checks, and goes down to the agent it stops.
      // KJC-TSK-1660: nobody crashes: each group steps aside from where the others stood last frame.
      const groups = { floor: floor.bodies(), plumbers: plumbers.bodies(), coffee: coffee.bodies(), ragan: raganBody ? [raganBody] : [] };
      const othersOf = (name) => Object.entries(groups).filter(([group]) => group !== name).flatMap(([, bodies]) => bodies);
      floor.avoid(othersOf('floor'));
      plumbers.avoid(othersOf('plumbers'));
      coffee.avoid(othersOf('coffee'));
      tags.push(...moveRagan(now, othersOf('ragan')));
      flyRelease(now);
      // KJC-TSK-1623: the stack waits for the release; it goes once the drone lifts that release's pile.
      const lifted = !flight || tableCards(flight, now, null) !== flight.cards;
      stacked = stackOf([...folded], state.cards ?? [], lifted ? state.release : flight.before);
      stack.show(stacked, hall.count());
      conduct(now);
      // KJC-TSK-1852: Solomon's post is empty while a solomon worker is on the floor (the review post, in moveReviews).
      const busy = rowBusy(floor.working());
      if (rowPosts) rowPosts.solomon.group.visible = !busy.has('solomon');
      tags.push(...movePieces(now), ...moveReviews(now, busy));
      const scheduled = droneTrips(errands);
      errands = scheduled.filter((trip) => now < trip.start + WALL_DRONE_TRIP_MS);
      // KJC-BUG-0701: one bench layout for the notes and the wall drone, which takes and leaves each card where its note is.
      const benchOf = {
        cards: atHome(state.cards ?? [], hall.names()), xOf: hall.xOf, zOf: hall.zOf,
        carried: new Set(errands.map((trip) => trip.id)), waiting: awaitingPickup(scheduled, now),
      };
      const wallPose = wallDroneAt(scheduled, now, hall.xOf, hall.zOf, hall.count(), (trip) => noteSpotOf(trip, benchOf));
      wallDroneOut = !wallPose.docked;
      wallDrone.show(wallPose, now);
      hall.frameBelts(now); // KJC-TSK-1639
      // KJC-BUG-0623: workshops fade in and out, and slide to their places; KJC-TSK-1870: a closed gap shortens the row.
      if (hall.frame(now)) refit({ glide: true });
      plumbers.frame(now, hall.xOf, hall.zOf, boothAt(hall.count())); // KJC-TSK-1642
      coffee.update(floor.hosts(now), now); // KJC-TSK-1663: a cup for a host that waits, taken back when it works
      coffee.frame(now, boothAt(hall.count()));
      debates.frame(now);
      benchNotes.frame(benchOf.cards, hall.xOf, benchOf.carried, hall.zOf, benchOf.waiting);
      tags.push(...showSigns());
      const sentinel = sentinelAt(watch, now, hall.xOf, hall.zOf);
      pieces.sentinel.group.position.set(sentinel.x, sentinel.y, sentinel.z);
      pieces.sentinel.group.rotation.y = sentinel.yaw;
      // KJC-TSK-1843 (#5091): the beam lands on the seat of the very host session it checks.
      const seatOf = (sid) => floor.present().find((w) => w.role === 'host' && w.id === sid)?.slot;
      sentinelBeam.show(beamAt(watch, now, hall.xOf, hall.zOf, seatOf), now);
      // KJC-TSK-1874: the Ledger's and the Steward's beams, next to the Sentinel's.
      for (const [piece, beamMesh] of Object.entries(lookoutMeshes)) beamMesh.show(lookoutBeamAt(lookoutBeams[piece], now, hall.xOf, hall.zOf), now);
      // KJC-TSK-1584: it blinks its own light each time it lets a host's call through.
      const watchLight = lights.sentinel ?? DARK;
      pieces.sentinel.setLight(Math.max(watchLight.gold, blinkAt(watch, now)), watchLight.red);
      tags.push(...showMarks(now));
      for (const cue of director.active(now)) {
        const flash = cueLevel(cue, now);
        const piece = pieces[cue.piece];
        const base = lights[cue.piece] ?? DARK;
        // KJC-TSK-1853: the running state (amber) wins over the last verdict's cue.
        if (!cueMayLight(base)) continue;
        if (cue.tone === 'refuse') piece.setLight(base.gold, Math.max(base.red, flash), base.amber ?? 0);
        else piece.setLight(Math.max(base.gold, flash), base.red, base.amber ?? 0);
        if (cue.count > 1) tags.push(overPiece(`×${cue.count}`, piece.group.position, camera, origin));
      }
      // atril turns a page per skill; its sheets are the film's, so the skill's real name rides above it.
      const page = turnAt(turn, now);
      if (page) {
        stand.turnTo(page.page, page.fraction);
        tags.push(overPiece(page.skill, stand.group.position.clone().setY(2.3), camera, origin, 'stage-worker'));
      } else if (turn) {
        stand.turnTo(0, 1);
        turn = null;
      }
      counts.replaceChildren(...tags, ...floor.frame(now));
    },
  };
  return api;
}
