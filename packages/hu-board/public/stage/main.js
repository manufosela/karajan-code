// KJC-TSK-1398 (ADR 0046, 0047): kj stage, the factory at rest. The film's cast
// works the hall and each station shows the last real state of the project;
// nothing is simulated. The live cues come from the director (KJC-TSK-1399).
import * as THREE from 'three';
import { buildFactory, createFactory, framing, relayFloor } from './factory.js';
import { roomLight } from './light.js';
import { glideAt } from './camera-glide.js';
import { CAMERA, fitWidth, tiltBy } from './camera-fit.js';
import { hallSpan, mailboxSpot, viewCentre } from './layout.js';
import { floorFor } from './warehouse.js';
import { glowAt } from './mail.js';
import { createMailbox } from './mailbox.js';
import { createLive } from './live.js';
import { acrossLanes } from './rest.js';
import { boardToken, withToken } from './token.js';
import { fetchPanel } from './panel.js';
import { listenPan, listenZoom, panTarget } from './zoom.js';
import { MARK_MS } from './marks.js';
import { mountAvatarPanel } from './avatar-panel.js';
import { mountStatusFold } from './status-fold.js';
import { censusLines, censusOf } from './census.js';
import { liveEntries, opensInPlace, panelBadge, panelEntries, panelHref, panelLine, projectOf } from './project-panel.js';
import { byAccount, filterChoices, rememberAccount, rememberedAccount } from './account-filter.js';
import { mountLegend } from './legend-panel.js';
import { watchWorkshops } from './workshop-pointer.js';
import { storyPath } from './workshop-info.js';
import { mountHuPanel } from './hu-panel.js';
import { mountWallPanel } from './wall-panel.js';
import { mountMailPanel } from './mail-panel.js';
import { mountDebatePanel } from './debate-panel.js';
import { panelCells } from './governance-card.js';
import { factoryHref, noticeTitle, panelEvery, rememberView, viewHref, viewOf, viewSwitch } from './view-mode.js';
import { benchFrames, createProbe } from './bench.js';
import { rigWanted, useFigureMaker, useRobotMaker } from './robot-maker.js';
import { EVENT_BUSY_MS, INPUT_BUSY_MS, MAX_PIXEL_RATIO, createPacer, shadowDue } from './frame-pace.js';

// KJC-TSK-1892: the list view starts no 3D; switching reloads the page so nothing of it stays running.
const view = viewOf(location.search, () => localStorage);
// ADR 0048: nothing moves without a real event. The frames only play what events
// set going; someone who asked for no motion gets the lights and the list only.
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
// KJC-TSK-1892: the title the page has without notices; the tab adds their count to it.
const pageTitle = document.title;
const viewButton = document.getElementById('stage-view');
viewButton.textContent = viewSwitch(view).label;
viewButton.addEventListener('click', () => {
  const { next } = viewSwitch(view);
  rememberView(() => localStorage, next);
  location.assign(viewHref(location.search, next));
});

/** KJC-TSK-1627: the task wall, large, on a click. */
const openWall = mountWallPanel({ dialog: document.getElementById('stage-wall-panel') });
const openMail = mountMailPanel({ dialog: document.getElementById('stage-mail-panel') }); // KJC-TSK-1638
const openDebate = mountDebatePanel({ dialog: document.getElementById('stage-debate-panel') }); // HU-6192

/** KJC-BUG-0557: how often the scene checks itself against the board's state. */
const RESYNC_MS = 60 * 1000;

let canvas = document.getElementById('stage');
const status = document.getElementById('stage-status');
// KJC-TSK-1694: the status lines fold and unfold; the choice stays in this browser.
const statusFold = document.getElementById('stage-status-fold');
mountStatusFold({ button: statusFold, list: status, storage: () => localStorage });
// KJC-TSK-1613: the factory on screen, which the panel switches without reloading the page.
let project = projectOf(location.search);
/** KJC-TSK-1613: the factory drawn now: how to stop it, and what a saved avatar dresses. */
let current = null;
/** KJC-TSK-1613: the old canvas goes with every listener on it; the new one takes its place. */
const freshCanvas = () => {
  const next = canvas.cloneNode(false);
  canvas.replaceWith(next);
  canvas = next;
};
// KJC-BUG-0492: off loopback the board asks for its token, as on the RAG and Wiki pages.
const token = boardToken(location.search, () => localStorage);
// KJC-TSK-1468: the loading indicator goes with the first word, once that frame is drawn.
const loading = document.getElementById('stage-loading');
const loaded = () => requestAnimationFrame(() => { loading.hidden = true; });
// KJC-TSK-1608: a line is a text, or a status entry with its tone and whether it is the newest.
const itemOf = (line) => (typeof line === 'string'
  ? { textContent: line }
  : { textContent: line.text, className: `stage-tone-${line.tone}${line.newest ? ' stage-newest' : ''}` });
const tell = (lines) => { status.replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), itemOf(line)))); loaded(); };

/** Builds the hall with one workshop per lane; returns its pieces, crew, hall and render. */
function buildScene(lanes, signal) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  const { scene, camera, target, floor: ground } = createFactory(renderer);
  const releaseRoomLight = roomLight(scene, new THREE.PMREMGenerator(renderer));
  signal.addEventListener('abort', releaseRoomLight, { once: true });
  // KJC-TSK-1893: the shadows are redone at most every SHADOW_EVERY_MS, not on every frame.
  // With no motion there is no loop to redo them later, so every render redoes them (codex, PR #5503).
  renderer.shadowMap.autoUpdate = false;
  let floor = ground;
  let laidFloor = null;
  const HALL_CENTRE_Z = target.z;
  const { crew, pieces, stand, showRowAgents, rowPosts, hall, wall, releaseTable, versionBoard } = buildFactory(scene, lanes);
  let shadowAt = -Infinity;
  const render = () => {
    const now = performance.now();
    if (still || shadowDue(shadowAt, now)) { renderer.shadowMap.needsUpdate = true; shadowAt = now; }
    renderer.render(scene, camera);
  };
  // The camera pulls back as the hall grows or the screen narrows, so every workshop
  // fits; the wheel or a pinch brings it closer or further (KJC-TSK-1433).
  let zoom = 1;
  // KJC-TSK-1847: how high the camera looks from; Shift and the wheel change it.
  let elevation = CAMERA.elevation;
  // KJC-TSK-1592: how far a drag has walked the view from the middle of the hall.
  let pan = { x: 0, z: 0 };
  // KJC-TSK-1655: when the hall grows or shrinks (`glide`), the camera glides to its new framing.
  let glide = null;
  const look = (pos, at) => {
    camera.position.set(pos.x, pos.y, pos.z);
    camera.lookAt(at.x, at.y, at.z);
  };
  const refit = ({ glide: smoothly = false } = {}) => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    // KJC-TSK-1828: one row, so there is no depth to fit: the camera looks at the middle of the line.
    const n = hall.count();
    const from = { pos: camera.position.clone(), target: target.clone() };
    target.x = viewCentre(hall.count()) + pan.x;
    target.z = HALL_CENTRE_Z + pan.z;
    // KJC-TSK-1828: and the floor reaches from the booth to the rack, whatever the number of workshops.
    const laid = floorFor(n);
    // KJC-TSK-1842: also when the rows change its depth.
    if (!laidFloor || ['x', 'width', 'z', 'depth'].some((k) => laid[k] !== laidFloor[k])) {
      floor = relayFloor(scene, floor, laid);
      laidFloor = laid;
    }
    const to = { pos: target.clone().add(framing(fitWidth(n), camera.aspect, elevation).multiplyScalar(zoom)), target: target.clone() };
    glide = smoothly && !matchMedia('(prefers-reduced-motion: reduce)').matches ? { from, to, at: performance.now() } : null;
    look(glide ? from.pos : to.pos, glide ? from.target : to.target);
    camera.updateProjectionMatrix();
    render();
  };
  /** KJC-TSK-1655: one step of the camera's glide at `now`; returns whether it is still gliding. */
  const glideCamera = (now) => {
    const at = glideAt(glide, now);
    if (!at && glide) look(glide.to.pos, glide.to.target);
    if (!at) { glide = null; return false; }
    look(at.pos, at.target);
    return true;
  };
  addEventListener('resize', () => refit(), { signal });
  listenZoom(canvas, (k) => { zoom = k; refit(); }, undefined, (delta) => { elevation = tiltBy(elevation, delta); refit(); });
  // KJC-TSK-1592: dragging walks over the hall at any zoom, and stops at its edge.
  listenPan(canvas, (dx, dy) => {
    const metresPerPx = (2 * camera.position.distanceTo(target) * Math.tan((camera.fov * Math.PI) / 360)) / innerHeight;
    pan = panTarget(pan, dx, dy, metresPerPx, hallSpan(hall.count()));
    refit();
  });
  refit();
  return { scene, pieces, crew, stand, showRowAgents, rowPosts, hall, wall, releaseTable, versionBoard, camera, render, refit, glideCamera, renderer };
}

/** KJC-TSK-1569 (ADR 0056): this person's avatar from the board; none when it cannot be read. */
async function fetchAvatar() {
  try {
    const res = await fetch('/api/stage/me', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** KJC-TSK-1570: keeps `avatar` on the board; answers what it kept, or throws why it did not. */
async function saveAvatar(avatar) {
  const res = await fetch('/api/stage/me', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(avatar),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * KJC-TSK-1570: the Avatar button opens the panel; a saved avatar dresses the robots on screen at
 * once. KJC-TSK-1613: mounted once, it dresses whichever scene is drawn when it is saved.
 */
let avatarTarget = null;
function offerAvatarPanel(scene) {
  const button = document.getElementById('stage-avatar');
  if (!avatarTarget) mountAvatarPanel({ button, dialog: document.getElementById('stage-avatar-panel'), load: fetchAvatar, save: saveAvatar, onSaved: (avatar) => avatarTarget.setAvatar(avatar) });
  avatarTarget = scene;
  button.hidden = false;
}

/** KJC-TSK-1621: a workshop's HU, from the board, in its dialog; the project is the one on screen. */
const openHu = mountHuPanel({
  dialog: document.getElementById('stage-hu-panel'),
  boardHref: () => `/#board/${encodeURIComponent(project)}`,
  load: async (id) => {
    const res = await fetch(storyPath(project, id), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (res.status === 404) return null; // the board keeps no record of it
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
});

/** The last real state of the project, or the reason the board could not give it. */
async function fetchState() {
  try {
    const res = await fetch(`/api/stage/state?project=${encodeURIComponent(project)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const body = await res.json();
    // ADR 0048: the state of every lane, newest first; a board without lanes answers the main checkout's.
    return res.ok ? { state: body.lanes ? acrossLanes(body.lanes) : body } : { error: body.error };
  } catch (err) {
    return { error: `the board did not answer (${err.message})` };
  }
}

/** KJC-TSK-1840: each agent's quota or spend from /api/quota; null, with the reason logged, when it does not answer. */
async function fetchQuota() {
  try {
    const res = await fetch('/api/quota', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `status ${res.status}`);
    return body.agents;
  } catch (err) {
    console.warn(`kj stage: no quota: ${err.message}`);
    return null;
  }
}

/** KJC-TSK-1685: the governance card on top: a cell per role, its agent in its colour, a stand-in in amber. */
function drawGovernance(panel, quota) {
  const card = document.getElementById('stage-governance');
  const cells = panelCells(panel, quota ?? []).map(({ role, agent, colour, standIn, quota: line }) => {
    const cell = Object.assign(document.createElement('div'), { className: standIn ? 'stage-gov-cell stage-gov-standin' : 'stage-gov-cell' });
    const name = Object.assign(document.createElement('strong'), { textContent: agent });
    if (!standIn) name.style.color = colour; // a stand-in reads dark on its amber
    cell.append(Object.assign(document.createElement('small'), { textContent: role }), name);
    if (line) cell.append(Object.assign(document.createElement('span'), { className: 'stage-gov-quota', textContent: line }));
    if (standIn) cell.append(Object.assign(document.createElement('em'), { textContent: standIn }));
    return cell;
  });
  card.replaceChildren(...cells);
  card.hidden = !cells.length;
}

/**
 * KJC-TSK-1934 (ADR 0081 phase 0): with ?bench=N, a probe of the first N frames the loop draws that
 * publishes their summary once; null without ?bench, so nothing is measured.
 */
function benchProbe() {
  const frames = benchFrames(location.search);
  if (frames === 0) return null;
  return createProbe(frames, (summary) => {
    globalThis.__stageBench = summary;
    // eslint-disable-next-line no-console -- the one opt-in line a script reads (npm run bench:stage)
    console.info('[kj-stage bench]', JSON.stringify(summary));
  });
}

/**
 * KJC-TSK-1613: draws `project`'s factory until `signal` aborts; then its events, timers and
 * frames stop and its renderer lets the canvas go.
 */
async function start(signal) {
  document.getElementById('stage-project').textContent = `kj stage · ${project}`;
  const { state, error } = await fetchState();
  if (signal.aborted) return;
  if (error) { tell([`The board cannot read this project: ${error}`]); return; }
  const scene = buildScene((state.lanes ?? [{ lane: 'main' }]).map((l) => l.lane), signal);
  // The browser keeps only a few WebGL contexts: the old one is let go, not left for the collector.
  signal.addEventListener('abort', () => { scene.renderer.dispose(); scene.renderer.forceContextLoss(); });
  // The status list never goes blank: with nothing to tell, it says so (also after a live event).
  const tellState = (lines) => tell(lines.length ? lines : ['Nothing has happened in this project yet: the stage is at rest.']);
  const live = createLive(scene, { state, tell: tellState, counts: document.getElementById('stage-counts'), avatar: await fetchAvatar(), still });
  if (signal.aborted) return;
  tellState(live.settle().ordered);
  offerAvatarPanel(live);
  // KJC-TSK-1893, 2035: 30 frames a second while an event, the pointer or something travels, 20 while somebody
  // gestures in the factory (a frame costs a third of what it did), about 6 when nobody is in it;
  // the opening settles at full pace.
  const pacer = createPacer();
  pacer.wake(performance.now(), EVENT_BUSY_MS);
  const probe = benchProbe();
  if (still && probe) probe.cannot('reduced motion: the stage draws no frame loop to measure');
  // KJC-BUG-0578: the factory's mailbox at the front right of its hall, lit while handoffs wait.
  const mailbox = createMailbox();
  scene.scene.add(mailbox.group);
  const play = (ms) => {
    if (scene.glideCamera(ms)) pacer.wake(ms, INPUT_BUSY_MS); // KJC-TSK-1655
    live.frame(ms);
    pacer.moves(live.motion());
    const at = mailboxSpot(scene.hall.count());
    mailbox.group.position.set(at.x, 0, at.z);
    mailbox.group.scale.setScalar(at.scale);
    mailbox.light(glowAt(live.pending(), ms, still));
  };
  play(performance.now());
  scene.render();
  // KJC-TSK-1600: the mouse over a robot, or a tap on it (a press that does not drag), shows its
  // full label; without motion, each pointing draws one frame.
  const pointAt = (at) => { live.point(at); if (still) { play(performance.now()); scene.render(); } };
  let pressed = null;
  canvas.addEventListener('pointermove', (e) => {
    pacer.wake(performance.now(), INPUT_BUSY_MS);
    if (e.pointerType === 'mouse') pointAt({ left: e.clientX, top: e.clientY });
  });
  canvas.addEventListener('pointerleave', () => pointAt(null));
  canvas.addEventListener('pointerdown', (e) => {
    pacer.wake(performance.now(), INPUT_BUSY_MS);
    pressed = { left: e.clientX, top: e.clientY };
  });
  canvas.addEventListener('wheel', () => pacer.wake(performance.now(), INPUT_BUSY_MS), { passive: true });
  // KJC-TSK-1620: the workshop under the pointer says its whole name and its HU; KJC-TSK-1621: a
  // tap or a click that does not drag opens that HU.
  let cards = state.cards ?? [];
  const tapAt = watchWorkshops({ openDebate, canvas, scene, tip: document.getElementById('stage-tip'), cardsOf: () => cards, openHu, thingsOf: () => live.things(), figuresOf: () => live.reviewFigures(), openWall, openMail });
  canvas.addEventListener('pointerup', (e) => {
    const tap = pressed && Math.hypot(e.clientX - pressed.left, e.clientY - pressed.top) < 8;
    if (tap && e.pointerType !== 'mouse') pointAt({ left: e.clientX, top: e.clientY });
    if (tap) tapAt(e);
  });
  const events = new EventSource(withToken(`/api/events?project=${encodeURIComponent(project)}`, token));
  signal.addEventListener('abort', () => events.close());
  events.onmessage = ({ data }) => {
    live.push(JSON.parse(data), performance.now());
    pacer.wake(performance.now(), EVENT_BUSY_MS);
    // Without motion, each event still draws one frame: its lights, marks and gates, and
    // another once its mark has expired, so nothing stays lit (KJC-TSK-1437).
    if (still) {
      const draw = () => { if (!signal.aborted) { play(performance.now()); scene.render(); } };
      draw();
      setTimeout(draw, MARK_MS + 50);
    }
  };
  // KJC-TSK-1670, 1685: who is coder, reviewer and solomon, on a card on top, on open and with every check.
  const showGovernance = async () => {
    const [panel, quota] = await Promise.all([fetchPanel(project, token), fetchQuota()]);
    if (signal.aborted) return;
    drawGovernance(panel, quota);
    // KJC-TSK-1850: the row's reviewer and Solomon follow the panel, on open and on every resync.
    scene.showRowAgents(panel);
    if (still) scene.render();
  };
  showGovernance();
  signal.addEventListener('abort', () => drawGovernance(null));
  // KJC-BUG-0557: every minute, the scene checks itself against the board's state.
  const resync = setInterval(async () => {
    showGovernance();
    const now = await fetchState();
    if (now.state && !signal.aborted) live.resync(now.state, performance.now());
    if (now.state?.cards) cards = now.state.cards;
  }, RESYNC_MS);
  signal.addEventListener('abort', () => clearInterval(resync));
  const frame = (ms) => {
    if (signal.aborted) return;
    requestAnimationFrame(frame);
    if (!pacer.due(ms, document.hidden)) return;
    // KJC-TSK-1934 (ADR 0081 phase 0): the whole frame, update and render, is what the budget counts.
    const t0 = probe ? performance.now() : 0;
    play(ms);
    scene.render();
    probe?.record({ calls: scene.renderer.info.render.calls, triangles: scene.renderer.info.render.triangles, cpuMs: performance.now() - t0 });
  };
  if (!still) requestAnimationFrame(frame);
}

/**
 * KJC-TSK-1590: the side panel of projects; each opens its factory alone. It folds on a narrow
 * screen behind its button.
 */
async function mountProjectPanel() {
  const panel = document.getElementById('stage-projects');
  const toggle = document.getElementById('stage-projects-toggle');
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    panel.classList.toggle('stage-projects-open', open);
  });
  // KJC-TSK-1652 (the maintainer, 2026-11-16): a light summary, not the whole map, asked again at the
  // pace of its view (KJC-TSK-1892) so its amber numbers go once the notices are resolved.
  const summary = () => fetch('/api/stage/summary', { headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => null);
  const res = await summary();
  if (!res?.ok) { panel.querySelector('p').textContent = 'The board did not list its projects.'; return; }
  const factories = await res.json();
  if (!factories.length) { panel.querySelector('p').textContent = 'The board knows no project with a folder on this machine.'; return; }
  showPanel(panel, factories);
  setInterval(async () => {
    const again = await summary();
    if (again?.ok) showPanel(panel, await again.json());
  }, panelEvery(view));
}

// KJC-TSK-1862: the account the panel filters by, and the factories to draw again on a new choice.
let account = rememberedAccount(() => localStorage);
let lastFactories = [];

function accountButton(panel, choice) {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: choice.label });
  button.addEventListener('click', () => {
    account = choice.account;
    rememberAccount(() => localStorage, account);
    showPanel(panel, lastFactories);
  });
  return button;
}

/** KJC-TSK-1862: rebuilt only when the accounts offered change, to keep the keyboard focus. */
function showAccountFilter(panel, choices) {
  const group = document.getElementById('stage-accounts');
  const offered = choices.map((c) => c.label).join(' ');
  if (group.dataset.offered !== offered) group.replaceChildren(...choices.map((c) => accountButton(panel, c)));
  group.dataset.offered = offered;
  group.hidden = !choices.length;
  choices.forEach((c, i) => group.children[i].setAttribute('aria-pressed', String(c.pressed)));
}

/** KJC-TSK-1862: the row of a project's accounts; nothing without a session. */
function accountRow({ accounts }) {
  if (!accounts.length) return [];
  const row = Object.assign(document.createElement('span'), { className: 'stage-account-row' });
  row.append(...accounts.map((name) => Object.assign(document.createElement('span'), { className: 'stage-account', textContent: name })));
  return [row];
}

/** The projects panel's entries for `factories`, the open one marked. */
function showPanel(panel, factories) {
  // KJC-TSK-1690: only the factories with a session on, and the one on screen.
  // KJC-TSK-1718: the census of every factory, over the list.
  const census = document.getElementById('stage-census');
  const lines = censusLines(censusOf(factories));
  for (const dd of census.querySelectorAll('dd')) dd.textContent = lines[dd.dataset.census];
  census.hidden = false;
  lastFactories = factories;
  const live = liveEntries(panelEntries(factories, project));
  const shown = byAccount(live, account); // KJC-TSK-1862
  // KJC-TSK-1892: the tab tells the notices, to see them from another tab.
  document.title = noticeTitle(pageTitle, shown);
  showAccountFilter(panel, filterChoices(live, account));
  const note = panel.querySelector('p');
  note.hidden = shown.length > 0;
  note.textContent = live.length ? `No project has a session of ${account} open.` : 'No project has a session on.';
  const items = shown.map((entry) => {
    const link = Object.assign(document.createElement('a'), { href: factoryHref(panelHref(entry.project), location.search) });
    link.dataset.project = entry.project;
    if (entry.current) link.setAttribute('aria-current', 'page');
    // KJC-TSK-1613: from one factory, a plain click switches to the other in the same page.
    // KJC-TSK-1892: from the list view the link is followed, so no 3D factory starts behind it.
    link.addEventListener('click', (event) => {
      if (view === 'list' || !opensInPlace(event)) return;
      event.preventDefault();
      if (entry.project === project) return;
      history.pushState(null, '', link.href);
      switchTo(entry.project);
    });
    const what = Object.assign(document.createElement('small'), { textContent: panelLine(entry) });
    const name = Object.assign(document.createElement('strong'), { textContent: entry.name });
    // KJC-TSK-1605: an amber badge on a factory that needs the human, also said aloud.
    const badge = panelBadge(entry);
    if (badge) {
      const mark = Object.assign(document.createElement('span'), { className: 'stage-attention', textContent: badge.text });
      mark.setAttribute('aria-label', badge.label);
      name.append(' ', mark);
    }
    link.append(name, what, ...accountRow(entry));
    const item = document.createElement('li');
    item.append(link);
    return item;
  });
  panel.querySelector('ul').replaceChildren(...items);
}

/** KJC-TSK-1613: draws `project`'s factory, stopping the one drawn before; none, the word to pick one. */
async function showFactory() {
  current?.abort();
  current = new AbortController();
  if (project) await start(current.signal);
  else tell(['Pick a project in the panel to open its factory.']);
}

/** KJC-TSK-1613: leaves the factory on screen for `next`'s, in the same page and canvas place. */
function switchTo(next) {
  project = next;
  for (const link of document.querySelectorAll('#stage-projects a[data-project]')) {
    if (link.dataset.project === next) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  current?.abort();
  freshCanvas();
  loading.hidden = false;
  status.replaceChildren();
  return showFactory();
}

/**
 * KJC-TSK-1938 (ADR 0081 phase 2, ADR 0082), KJC-TSK-1943: the board builds its robots from the rigged glb
 * by default; ?rig=0 keeps the cast's primitive robot and never loads the module. If the glb fails to load,
 * the cast's robot stays. KJC-TSK-1944: the agent figure the same, each falling back on its own.
 */
async function rigIfAsked() {
  if (!rigWanted(location.search)) return;
  try {
    const { loadRiggedRobot, createRiggedRobot } = await import('./board-only/rigged-robot.js');
    const template = await loadRiggedRobot();
    useRobotMaker((look) => createRiggedRobot(template, look));
  } catch (error) {
    console.warn('kj stage: the rigged robot did not load, the cast robot stays', error);
  }
  try {
    const { loadRiggedFigure, createRiggedFigure } = await import('./board-only/rigged-robot.js');
    const template = await loadRiggedFigure();
    useFigureMaker((look) => createRiggedFigure(template, look));
  } catch (error) {
    console.warn('kj stage: the rigged figure did not load, the primitive figure stays', error);
  }
}

/** One factory, or the word to pick one in the panel. */
async function startStage() {
  if (document.createElement('canvas').getContext('webgl2')) {
    await rigIfAsked();
    // KJC-TSK-1613: back and forward walk the factories the panel opened, without reloading either.
    addEventListener('popstate', () => switchTo(projectOf(location.search)));
    await showFactory();
  } else tell(['This browser has no WebGL2, so the 3D stage cannot be drawn.']);
}

// KJC-TSK-1617: the Cast button, in the factory. KJC-TSK-1618: each card's
// portrait, drawn the first time the legend opens, in this person's avatar; none without WebGL2.
let portraits = null;
const portraitOf = async (card) => {
  portraits ??= Promise.all([import('./legend-portraits.js'), fetchAvatar()]).then(([{ createPortraits }, own]) => createPortraits(own));
  return (await portraits)(card);
};
const canDraw = Boolean(document.createElement('canvas').getContext('webgl2'));
mountLegend({ button: document.getElementById('stage-cast'), dialog: document.getElementById('stage-cast-panel'), portraitOf: canDraw ? portraitOf : null });
// KJC-TSK-1590: the panel and the scene load side by side; neither waits for the other.
/** KJC-TSK-1892: the list view, with no WebGL, render loop or factory event stream. */
function showListOnly() {
  document.body.dataset.view = 'list';
  canvas.hidden = true;
  loading.hidden = true;
  document.getElementById('stage-log').hidden = true;
  document.getElementById('stage-projects-toggle').setAttribute('aria-expanded', 'true');
  document.getElementById('stage-projects').classList.add('stage-projects-open');
}

if (view === 'list') {
  showListOnly();
  await mountProjectPanel();
} else await Promise.all([mountProjectPanel(), startStage()]);
