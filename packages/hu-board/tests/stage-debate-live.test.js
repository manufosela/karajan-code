// HU-6189: createLive feeds debate-floor from lanes and cards on opening, events and resync, draws it and counts it in motion().
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { debateAt } from '../public/stage/debate.js';
import { STATIONS } from '../public/stage/layout.js';
import { createLive } from '../public/stage/live.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';

const PANEL = [{ role: 'tester', agent: 'codex', model: null }, { role: 'coder', agent: 'claude', model: null }, { role: 'reviewer', agent: 'agy', model: null }];
const fullRound = (agree = false) => PANEL.map(({ role }) => ({ role, agree, items: [] }));
const debate = (extra = {}) => ({ card: 'HU-1', panel: PANEL, rounds: [fullRound()], contract: [], ended: null, state: 'debating', turn: 'tester', ...extra });
const card = (id, status, at = '2026-12-20T10:00:00Z') => ({ id, title: `MARKER_${id}`, status, lane: 'main', at });
const noopCtx = () => new Proxy({}, { get: (t, k) => t[k] ?? (() => ({ width: 10, addColorStop() {} })) });
const blockAt = (scene, i) => scene.children.find((c) => Math.hypot(c.position.x - debateAt(i).x, c.position.z - debateAt(i).z) < 0.01);

let clock, built;
const at = (t, fn) => { clock = t; fn(t); };

function mount(initial, { still = false } = {}) {
  const scene = new THREE.Scene();
  const pieces = Object.fromEntries(STATIONS.map((id) => [id, { group: new THREE.Group(), setLight() {} }]));
  const crew = { conductor: createAgentFigure({ color: 0xffffff, name: 'karajan' }), rag: createAgentFigure({ color: 0xf59e0b, name: 'kaRAGan' }), watch: createAgentFigure({ color: 0x38bdf8, name: 'kaWATCHan' }) };
  built = [];
  const names = (initial.lanes ?? []).map((l) => l.lane);
  const hall = { names: () => (names.length ? names : ['main']), count: () => Math.max(1, names.length), xOf: () => 0, zOf: () => 0, ensure: () => false, remove: () => false, pack() {}, showStatus() {}, showPipeline() {}, lightTdd() {}, lightSonar() {}, lightGates() {}, lightConsole() {}, frameBelts() {}, frame: () => false };
  const live = createLive({
    scene, pieces, crew, camera: new THREE.PerspectiveCamera(), stand: { group: new THREE.Group(), turnTo() {} }, hall,
    wall: { show() {}, place() {} }, releaseTable: { show() {}, place() {} }, versionBoard: { show() {}, place() {} }, refit() {}, rowPosts: { solomon: { group: new THREE.Group() } },
  }, { state: initial, tell() {}, counts: { replaceChildren() {} }, warehouse: false, still });
  return { scene, live };
}

beforeEach(() => {
  [clock, built] = [0, []];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('document', { createElement: () => ({ width: 512, height: 256, style: {}, getContext: noopCtx }) });
  vi.stubGlobal('innerWidth', 800);
  vi.stubGlobal('innerHeight', 600);
  useFigureMaker((look) => { const robot = createAgentFigure(look); built.push(robot); return robot; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); useFigureMaker(createAgentFigure); });

describe('createLive debate floor wiring', () => {
  it('seats shownDebates on opening, draws the block whole and counts debating bodies in motion()', () => {
    const empty = mount({ lanes: [{ lane: 'main', working: [], debate: null }], cards: [], working: [] });
    empty.live.frame(0);
    expect(blockAt(empty.scene, 0)).toBeUndefined();
    expect(empty.live.motion()).toBe(null);
    const opened = mount({ lanes: [{ lane: 'main', working: [], debate: debate() }], cards: [], working: [] });
    opened.live.frame(0);
    expect(blockAt(opened.scene, 0)).toBeDefined();
    expect(blockAt(opened.scene, 0).scale.x).toBeCloseTo(1);
    expect(opened.live.motion()).toBe('gesture');
  });

  it('updates seats on debate and card events, animates with frame time and counts bodies in motion()', () => {
    const { scene, live } = mount({ lanes: [{ lane: 'main', working: [], debate: null }], cards: [], working: [] });
    live.frame(0);
    expect(live.motion()).toBe(null);
    at(1000, (t) => live.push({ type: 'debate', lane: 'main', debate: debate({ card: 'HU-1', turn: 'tester' }), at: '2026-12-20T10:00:00Z' }, t));
    at(1300, (t) => live.frame(t));
    expect(blockAt(scene, 0)).toBeDefined();
    expect(blockAt(scene, 0).scale.x).toBeGreaterThan(0.05);
    expect(blockAt(scene, 0).scale.x).toBeLessThan(1);
    expect(live.motion()).toBe('travel');
    at(1600, (t) => live.frame(t));
    expect(blockAt(scene, 0).scale.x).toBeCloseTo(1);
    expect(live.motion()).toBe('gesture');
    const speaker = built.find((r) => r.root.name === 'codex');
    const arm0 = [speaker.armR.pivot.rotation.z, speaker.armR.swing.rotation.x];
    at(1780, (t) => live.frame(t));
    expect([speaker.armR.pivot.rotation.z, speaker.armR.swing.rotation.x]).not.toEqual(arm0);
    at(2000, (t) => live.push({ type: 'debate', lane: 'feat', debate: debate({ card: 'HU-2', turn: 'coder' }), at: '2026-12-20T10:01:00Z' }, t));
    at(2600, (t) => live.frame(t));
    expect(blockAt(scene, 1)).toBeDefined();
    at(3000, (t) => live.push({ type: 'debate', lane: 'main', debate: null, at: '2026-12-20T10:02:00Z' }, t));
    at(3600, (t) => live.frame(t));
    expect(blockAt(scene, 0)).toBeUndefined();
    expect(blockAt(scene, 1)).toBeDefined();
    const signed = debate({ card: 'HU-2', state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(true)] });
    at(4000, (t) => {
      live.push({ type: 'card', id: 'HU-2', status: 'running', title: 'MARKER_HU-2', lane: 'feat', at: '2026-12-20T10:03:00Z' }, t);
      live.push({ type: 'debate', lane: 'feat', debate: signed, at: '2026-12-20T10:03:01Z' }, t);
      live.frame(t);
    });
    expect(blockAt(scene, 1)).toBeDefined();
    expect(live.motion()).toBe(null);
    at(5000, (t) => live.push({ type: 'card', id: 'HU-2', status: 'failed', title: 'MARKER_HU-2', lane: 'feat', at: '2026-12-20T10:04:00Z' }, t));
    at(5600, (t) => live.frame(t));
    expect(blockAt(scene, 1)).toBeUndefined();
    expect(live.motion()).toBe(null);
  });

  it('updates the debate floor when lanes or cards change on resync', () => {
    const { scene, live } = mount({ lanes: [{ lane: 'main', working: [], debate: null }], cards: [], working: [] });
    live.frame(0);
    expect(blockAt(scene, 0)).toBeUndefined();
    const signed = debate({ card: 'HU-5', state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(true)] });
    at(1000, (t) => live.resync({ lanes: [{ lane: 'main', debate: signed }], cards: [card('HU-5', 'running', '2026-12-20T10:00:00Z')], working: [] }, t));
    at(1600, (t) => live.frame(t));
    expect(blockAt(scene, 0)).toBeDefined();
    expect(live.motion()).toBe(null);
    at(2000, (t) => live.resync({ lanes: [{ lane: 'main', debate: signed }], cards: [card('HU-5', 'done', '2026-12-20T10:01:00Z')], working: [] }, t));
    at(2600, (t) => live.frame(t));
    expect(blockAt(scene, 0)).toBeUndefined();
  });
});
