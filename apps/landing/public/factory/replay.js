// KJL-TSK-0163 (ADR 0052): the factory page's starter. It plays the recorded trace of one
// real task on the kj stage scene the board uses, copied at deploy by copy-stage.mjs.
import * as THREE from 'three';
import { timeline, asNow, shifted } from './replay-timeline.js';

const canvas = document.getElementById('stage');
const status = document.getElementById('stage-status');
const loading = document.getElementById('stage-loading');
const clock = document.getElementById('factory-clock');
const playButton = document.getElementById('factory-play');
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const utc = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });

const loaded = () => requestAnimationFrame(() => { loading.hidden = true; });
// KJL-BUG-0020 (KJC-TSK-1608): a line is a text, or a status entry with its tone and whether it is the newest.
const itemOf = (line) => (typeof line === 'string'
  ? { textContent: line }
  : { textContent: line.text, className: `stage-tone-${line.tone}${line.newest ? ' stage-newest' : ''}` });
const tell = (lines) => {
  status.replaceChildren(...lines.map((line) => Object.assign(document.createElement('li'), itemOf(line))));
  loaded();
};
const showTime = (at) => {
  clock.dateTime = at;
  clock.textContent = `${utc.format(new Date(at))} UTC`;
};

// The page that shows the scene lives in play/ (KJL-TSK-0159): its files are found from this module's URL.
async function loadScene() {
  const { dir } = await (await fetch(new URL('./stage.json', import.meta.url))).json();
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL(`./${dir}/stage.css`, import.meta.url).href }));
  const [factory, layout, live, rest, zoom, marks, warehouse, light] = await Promise.all(
    ['factory', 'layout', 'live', 'rest', 'zoom', 'marks', 'warehouse', 'light'].map((name) => import(`./${dir}/${name}.js`)),
  );
  // HU-6218: the board's camera fit and frame pace; their file names are no identifiers, so they load apart.
  const [cameraFit, framePace] = await Promise.all(['camera-fit', 'frame-pace'].map((name) => import(`./${dir}/${name}.js`)));
  return { factory, layout, live, rest, zoom, marks, warehouse, light, cameraFit, framePace };
}

/** HU-6218: the renderer as the board sets it, its pixel ratio capped as the board caps it. */
function createRenderer(framePace) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.setPixelRatio(Math.min(devicePixelRatio, framePace.MAX_PIXEL_RATIO));
  // KJC-TSK-1893: the shadows are redone at most every SHADOW_EVERY_MS, not on every frame.
  renderer.shadowMap.autoUpdate = false;
  return renderer;
}

/** HU-6218: a render that redoes the shadows when the board would; with no motion, every render does. */
const shadowedRender = (renderer, scene, camera, framePace) => {
  let shadowAt = -Infinity;
  return () => {
    const now = performance.now();
    if (still || framePace.shadowDue(shadowAt, now)) { renderer.shadowMap.needsUpdate = true; shadowAt = now; }
    renderer.render(scene, camera);
  };
};

/**
 * HU-6218: the room's light, set as the board sets it (KJC-TSK-2015). The board releases it when its
 * factory goes; this page's factory goes with the page (a restart reloads it), not when it is only cached.
 */
const lightRoom = (scene, renderer, { light }) => {
  const release = light.roomLight(scene, new THREE.PMREMGenerator(renderer));
  addEventListener('pagehide', (event) => { if (!event.persisted) release(); });
};

/** HU-6218: a floor that follows the hall, relaid when floorFor gives it another size (KJC-TSK-1842). */
const floorKeeper = (scene, ground, { factory, warehouse }) => {
  let floor = ground;
  let laid = null;
  return (n) => {
    const wanted = warehouse.floorFor(n);
    if (laid && ['x', 'width', 'z', 'depth'].every((k) => wanted[k] === laid[k])) return;
    floor = factory.relayFloor(scene, floor, wanted);
    laid = wanted;
  };
};

/** Builds the hall with one workshop per lane and frames it as the board's refit does (HU-6218). */
function buildScene(lanes, modules) {
  const { factory, layout, zoom, cameraFit, framePace } = modules;
  const renderer = createRenderer(framePace);
  const { scene, camera, target, floor: ground } = factory.createFactory(renderer);
  lightRoom(scene, renderer, modules);
  const { crew, pieces, stand, showRowAgents, rowPosts, hall, wall, releaseTable, versionBoard } = factory.buildFactory(scene, lanes);
  const render = shadowedRender(renderer, scene, camera, framePace);
  const layFloor = floorKeeper(scene, ground, modules);
  let level = 1;
  const refit = () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    const n = hall.count();
    target.x = layout.viewCentre(n);
    layFloor(n);
    camera.position.copy(target).add(factory.framing(cameraFit.fitWidth(n), camera.aspect, cameraFit.CAMERA.elevation).multiplyScalar(level));
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    render();
  };
  addEventListener('resize', refit);
  zoom.listenZoom(canvas, (k) => { level = k; refit(); });
  refit();
  return { scene, pieces, crew, stand, showRowAgents, rowPosts, hall, wall, releaseTable, versionBoard, camera, render, refit };
}

/** HU-6218: the panel the trace shows, the first agent it records in each role, for the row's posts. */
const panelOf = (events) => Object.fromEntries(['coder', 'reviewer', 'solomon']
  .map((role) => [role, events.find((e) => e.type === 'agent-activity' && e.role === role)?.agent])
  .filter(([, agent]) => agent));

function player(demo, live, scene, marks) {
  const steps = timeline(demo.events);
  let index = 0;
  let timer = null;
  let playing = false;
  const draw = () => { live.frame(performance.now()); scene.render(); };
  const idleLabel = () => (index >= steps.length ? 'Play again' : 'Play');
  const label = () => { playButton.textContent = playing ? 'Pause' : idleLabel(); };
  const finish = () => { playing = false; label(); };
  const step = () => {
    const { event } = steps[index];
    live.push(asNow(event, Date.now()), performance.now());
    showTime(event.at);
    if (still) { draw(); setTimeout(draw, marks.MARK_MS + 50); }
    index += 1;
    if (index >= steps.length) { finish(); return; }
    timer = setTimeout(step, steps[index].ms - steps[index - 1].ms);
  };
  // A fresh scene for every replay: reloading leaves no robot or label of the last one behind.
  const restart = () => { location.hash = 'play'; location.reload(); };
  const play = () => { if (index >= steps.length) { restart(); return; } playing = true; label(); step(); };
  const pause = () => { clearTimeout(timer); playing = false; label(); };
  playButton.addEventListener('click', () => (playing ? pause() : play()));
  document.getElementById('factory-restart').addEventListener('click', restart);
  const frame = (ms) => { live.frame(ms); scene.render(); requestAnimationFrame(frame); };
  if (!still) requestAnimationFrame(frame);
  label();
  if (!still || location.hash === '#play') play();
}

async function start() {
  const demo = await (await fetch(new URL('./demo-hu-6215.json', import.meta.url))).json();
  const modules = await loadScene();
  const state = modules.rest.acrossLanes(shifted(demo.state, Date.now() - Date.parse(demo.from)).lanes);
  const scene = buildScene(demo.lanes, modules);
  const tellState = (lines) => tell(lines.length ? lines : ['Nothing has happened in this task yet: the stage is at rest.']);
  const live = modules.live.createLive(scene, { state, tell: tellState, counts: document.getElementById('stage-counts') });
  scene.showRowAgents(panelOf(demo.events));
  tellState(live.settle().lines);
  scene.render();
  showTime(demo.from);
  player(demo, live, scene, modules.marks);
}

if (document.createElement('canvas').getContext('webgl2')) await start();
else tell(['This browser has no WebGL2, so the 3D scene cannot be drawn.']);
