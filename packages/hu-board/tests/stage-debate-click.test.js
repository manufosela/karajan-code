// HU-6192: debate hit-boxes, pointer tooltip/click/tap, stage.html dialog styling, and Solomon judge colour.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as THREE from '../public/stage/three-stage.min.js';
import { UNKNOWN_AGENT, accentOf } from '../public/stage/agent-colours.js';
import { createAgentFigure } from '../public/stage/agent-figure.js';
import { populate } from '../public/stage/crew.js';
import { DEBATE, debateAt, debateLook } from '../public/stage/debate.js';
import { createDebateFloor } from '../public/stage/debate-floor.js';
import { thingBoxes } from '../public/stage/hall-things.js';
import { STATIONS, mailboxSpot } from '../public/stage/layout.js';
import { createLive } from '../public/stage/live.js';
import { useFigureMaker } from '../public/stage/robot-maker.js';
import { onScreen } from '../public/stage/screen.js';
import { watchWorkshops } from '../public/stage/workshop-pointer.js';

const PANEL = [{ role: 'tester', agent: 'codex', model: null }, { role: 'coder', agent: 'claude', model: null }, { role: 'reviewer', agent: 'agy', model: null }];
const fullRound = (agree = false) => PANEL.map(({ role }) => ({ role, agree, items: [] }));
const debate = (extra = {}) => ({ card: 'HU-2', panel: PANEL, rounds: [fullRound()], contract: [], ended: null, state: 'debating', turn: 'tester', ...extra });
const noAgreement = (card = 'HU-5') => debate({ card, state: 'stopped', ended: 'stopped', turn: null, rounds: [fullRound(), fullRound(), fullRound()] });
const noopCtx = () => new Proxy({}, { get: (t, k) => t[k] ?? (() => ({ width: 10, addColorStop() {} })) });
const isUnder = (parent, node) => { for (let c = node; c; c = c.parent) if (c === parent) return true; return false; };
const meshHexes = (mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).flatMap((m) => [m?.color?.getHex?.(), m?.emissive?.getHex() || undefined]).filter((v) => v !== undefined);
const isSolomon = (robot) => { const h = new Set(); robot.root.traverse((o) => { if (o.isMesh) for (const x of meshHexes(o)) h.add(x); }); return h.has(0x5b2a86) && h.has(0xd4af37); };

function fakeCanvas() {
  const listeners = new Map();
  return {
    width: 512, height: 256, style: { cursor: '' }, getContext: noopCtx,
    addEventListener: (type, fn) => { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    fire: (type, ev) => { for (const fn of listeners.get(type) ?? []) fn(ev); },
  };
}

function mountLive(initial, { rowPosts } = {}) {
  const scene = new THREE.Scene();
  const pieces = Object.fromEntries(STATIONS.map((id) => [id, { group: new THREE.Group(), setLight() {} }]));
  const crew = { conductor: createAgentFigure({ color: 0xffffff, name: 'karajan' }), rag: createAgentFigure({ color: 0xf59e0b, name: 'kaRAGan' }), watch: createAgentFigure({ color: 0x38bdf8, name: 'kaWATCHan' }) };
  const names = (initial.lanes ?? []).map((l) => l.lane);
  const hall = {
    names: () => (names.length ? names : ['main']), count: () => Math.max(1, names.length),
    xOf: () => -12, zOf: () => 0, lineOf: () => '', ensure: () => false, remove: () => false,
    pack() {}, showStatus() {}, showPipeline() {}, lightTdd() {}, lightSonar() {}, lightGates() {}, lightConsole() {}, frameBelts() {}, frame: () => false,
  };
  const camera = new THREE.PerspectiveCamera(45, 1280 / 800, 0.1, 200);
  camera.position.set(0, 18, 28); camera.lookAt(0, 0, 2); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const sceneObj = {
    scene, pieces, crew, camera, stand: { group: new THREE.Group(), turnTo() {} }, hall,
    wall: { show() {}, place() {} }, releaseTable: { show() {}, place() {} }, versionBoard: { show() {}, place() {} }, refit() {},
    rowPosts: rowPosts ?? { solomon: { group: new THREE.Group() } },
  };
  return { scene, sceneObj, camera, live: createLive(sceneObj, { state: initial, tell() {}, counts: { replaceChildren() {} }, warehouse: false, still: true }) };
}

function parseCssRules(html) {
  const css = (/<style>([\s\S]*?)<\/style>/i.exec(html)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, ''), rules = [];
  const walkCss = (text) => {
    for (let i = 0, open; (open = text.indexOf('{', i)) !== -1;) {
      const selector = text.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < text.length && depth > 0) { if (text[j] === '{') depth += 1; else if (text[j] === '}') depth -= 1; j += 1; }
      const body = text.slice(open + 1, j - 1).trim();
      if (selector.startsWith('@media')) walkCss(body); else if (!selector.startsWith('@')) rules.push({ selector, body });
      i = j;
    }
  };
  walkCss(css);
  return rules;
}

let built, looks;
beforeEach(() => {
  [built, looks] = [[], []];
  vi.stubGlobal('innerWidth', 1280); vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('navigator', { language: 'en' }); vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('document', { createElement: (tag) => (tag === 'canvas' ? fakeCanvas() : { tagName: tag.toUpperCase(), textContent: '', style: {} }) });
  useFigureMaker((look) => { looks.push(look); const r = createAgentFigure(look); r.dispose = vi.fn(); built.push(r); return r; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); useFigureMaker(createAgentFigure); });

describe('thingBoxes with debate seats', () => {
  it('puts seated debate boxes first by seat id covering rug and sign, and matches before without seats', () => {
    const s0 = { lane: 'feat/hu-2', title: 'MARKER_0', debate: debate({ card: 'HU-2' }) }, s1 = { lane: 'feat/hu-9', title: 'MARKER_1', debate: debate({ card: 'HU-9' }) }, box = mailboxSpot(2);
    expect(thingBoxes(0, null, 1, [])).toEqual(thingBoxes(0, null, 1));
    expect(thingBoxes(3, box, 2, [null, null])).toEqual(thingBoxes(3, box, 2));
    expect(thingBoxes(2, box, 1, [s0, s1]).map((b) => b.id)).toEqual(['debate-0', 'debate-1', 'stack', 'release', 'wall', 'mailbox']);
    expect(thingBoxes(0, null, 1, [null, s1]).map((b) => b.id)).toEqual(['debate-1', 'release', 'wall']);
    expect(thingBoxes(0, null, 1, [s0, null]).map((b) => b.id)).toEqual(['debate-0', 'release', 'wall']);
    const boxes = thingBoxes(0, null, 1, [s0, s1]);
    for (const i of [0, 1]) {
      const b = boxes[i], c = debateAt(i), other = debateAt(1 - i);
      expect(b.min.x <= c.x - DEBATE.radius && b.max.x >= c.x + DEBATE.radius && b.min.z <= c.z - DEBATE.radius && b.max.z >= c.z + DEBATE.radius).toBe(true);
      expect(b.min.y <= 0 && b.max.y >= 3.3 && (other.x < b.min.x || other.x > b.max.x)).toBe(true);
    }
  });
});

describe('debate pointer hover, click and tap', () => {
  it('shows tooltip with pointer cursor on hover and opens only that debate on click or tap', () => {
    const d0 = debate({ card: 'HU-2', rounds: [fullRound(), [{ role: 'tester', agree: true, items: [] }]], turn: 'coder' });
    const d1 = debate({ card: 'HU-9', state: 'signed', ended: 'signed', turn: null, rounds: [fullRound(true)] });
    const { sceneObj, camera, live } = mountLive({
      lanes: [{ lane: 'feat/hu-2', working: [], debate: d0 }, { lane: 'feat/hu-9', working: [], debate: d1 }],
      cards: [{ id: 'HU-2', title: 'MARKER_HU2', status: 'running', at: '2026-12-27T10:00:00Z' }, { id: 'HU-9', title: 'MARKER_HU9', status: 'running', at: '2026-12-27T10:00:00Z' }],
      working: [],
    });
    live.frame(0);
    const canvas = fakeCanvas(), tip = { hidden: true, style: {}, children: [], replaceChildren(...nodes) { this.children = nodes; } };
    const [openHu, openWall, openMail, openDebate] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const tapAt = watchWorkshops({ canvas, scene: sceneObj, tip, cardsOf: () => live.cards(), openHu, thingsOf: () => live.things(), figuresOf: () => live.reviewFigures(), openWall, openMail, openDebate });

    const screenOf = (i) => onScreen(new THREE.Vector3(debateAt(i).x, 1, debateAt(i).z).project(camera), 1280, 800);
    const p0 = screenOf(0), p1 = screenOf(1);
    canvas.fire('pointermove', { clientX: p0.left, clientY: p0.top, pointerType: 'mouse' });
    const lines = tip.children.map((n) => n.textContent);
    expect([tip.hidden, lines[0], lines[2], canvas.style.cursor]).toEqual([false, 'Debate of HU-2', 'Click to read the whole debate', 'pointer']);
    expect(lines[1]?.includes(debateLook(d0).title) && lines[1]?.includes('feat/hu-2')).toBe(true);

    tapAt({ clientX: p0.left, clientY: p0.top, pointerType: 'mouse' });
    expect(openDebate).toHaveBeenCalledTimes(1);
    expect(openDebate).toHaveBeenLastCalledWith({ lane: 'feat/hu-2', title: 'MARKER_HU2', debate: d0 });
    expect([openHu.mock.calls.length, openWall.mock.calls.length, openMail.mock.calls.length, tip.hidden, canvas.style.cursor]).toEqual([0, 0, 0, true, '']);

    tapAt({ clientX: p1.left, clientY: p1.top, pointerType: 'touch' });
    expect(openDebate).toHaveBeenCalledTimes(2);
    expect(openDebate).toHaveBeenLastCalledWith({ lane: 'feat/hu-9', title: 'MARKER_HU9', debate: d1 });
    expect([openHu.mock.calls.length, openWall.mock.calls.length, openMail.mock.calls.length]).toEqual([0, 0, 0]);

    const main = readFileSync(new URL('../public/stage/main.js', import.meta.url), 'utf8');
    expect(main).toMatch(/import\s*\{[^}]*mountDebatePanel[^}]*\}\s*from\s*['"]\.\/debate-panel\.js['"]/);
    expect(main.includes('stage-debate-panel') && /watchWorkshops\([^)]*openDebate/.test(main)).toBe(true);
  });
});

describe('stage.html debate dialog', () => {
  it('defines stage-debate-panel with board colours, wrapping text, no left borders, no capitals by style and fits 360 px', () => {
    const html = readFileSync(new URL('../public/stage.html', import.meta.url), 'utf8');
    const dialogTag = /<dialog\b[^>]*\bid="stage-debate-panel"[^>]*>/.exec(html)?.[0];
    const rules = parseCssRules(html).filter((r) => /#stage-debate-panel\b|\.debate-/.test(r.selector));
    const panelCss = rules.filter((r) => r.selector.split(',').some((s) => s.trim() === '#stage-debate-panel')).map((r) => r.body).join('; ');
    const allCss = rules.map((r) => r.body).join('\n'), wideMins = [...allCss.matchAll(/(?:min-width\s*:\s*|minmax\(\s*)(\d+)px/gi)].map((m) => Number(m[1]));
    expect(dialogTag).toBeDefined();
    expect(dialogTag).toMatch(/\baria-labelledby="[^"]+"/);
    expect([/#0e1520|#0b111a|rgb\(14 21 32/i, /color\s*:\s*#e2e8f0/i, /#2a3a4e/i, /\b(?:max-)?width\s*:[^;]*(?:100vw|100%)/i, /\bbox-sizing\s*:\s*border-box\b/i].every((re) => re.test(panelCss))).toBe(true);
    expect(allCss).not.toMatch(/\bborder-(?:left|inline-start)\b/i);
    expect(allCss).not.toMatch(/\btext-transform\b/i);
    expect(allCss).toMatch(/\b(?:overflow-wrap\s*:\s*(?:anywhere|break-word)|word-break\s*:\s*break-word)\b/i);
    expect(wideMins.every((px) => px <= 320)).toBe(true);
  });
});

describe('Solomon judge colour from row post', () => {
  it('keeps the acting agent name on rowPosts in crew.js showRowAgents', () => {
    const { showRowAgents, rowPosts } = populate(new THREE.Scene());
    expect(rowPosts.solomon.agent ?? null).toBeNull();
    showRowAgents({ coder: 'claude', reviewer: 'codex', solomon: 'agy' });
    expect([rowPosts.solomon.agent, rowPosts.review.agent]).toEqual(['agy', 'codex']);
    showRowAgents({ coder: 'claude', reviewer: 'codex', solomon: 'agy', substitutions: { solomon: { declared: 'agy', acting: 'gemini', reason: 'quota' } } });
    expect(rowPosts.solomon.agent).toBe('gemini');
    showRowAgents(null);
    expect(rowPosts.solomon.agent ?? null).toBeNull();
  });

  it('dresses the debate judge from judgeOf(), rebuilds on change and late panel arrival, and keeps neutral grey without a name', () => {
    const d = noAgreement();
    const plain = createDebateFloor(new THREE.Scene(), { still: true });
    plain.update([{ lane: 'a', title: 'MARKER_T', debate: d }, null], 0);
    plain.frame(0);
    expect([looks.at(-1).color, isSolomon(built.at(-1))]).toEqual([UNKNOWN_AGENT, true]);

    [built, looks] = [[], []];
    let judge = null;
    const floor = createDebateFloor(new THREE.Scene(), { still: true, judgeOf: () => judge });
    floor.update([{ lane: 'a', title: 'MARKER_T', debate: d }, null], 0);
    floor.frame(0);
    const firstBuilt = [...built];
    expect(looks.at(-1).color).toBe(UNKNOWN_AGENT);

    judge = 'agy';
    floor.frame(100);
    const agyCount = built.length;
    expect(agyCount > firstBuilt.length && firstBuilt.every((r) => r.dispose.mock.calls.length === 1)).toBe(true);
    expect([looks.at(-1), isSolomon(built.at(-1))]).toEqual([{ color: accentOf('agy'), name: 'agy' }, true]);

    floor.frame(150);
    expect(built).toHaveLength(agyCount);

    judge = 'gemini';
    floor.frame(200);
    expect(built.length > agyCount && isSolomon(built.at(-1))).toBe(true);
    expect(looks.at(-1)).toEqual({ color: accentOf('gemini'), name: 'gemini' });

    judge = null;
    floor.frame(300);
    expect(looks.at(-1).color).toBe(UNKNOWN_AGENT);
  });

  it('wires rowPosts.solomon into createLive so late showRowAgents recolours the debate judge', () => {
    const { showRowAgents, rowPosts } = populate(new THREE.Scene());
    [built, looks] = [[], []];
    const { scene, live } = mountLive({
      lanes: [{ lane: 'main', working: [], debate: noAgreement('HU-5') }],
      cards: [{ id: 'HU-5', title: 'MARKER_HU5', status: 'running', at: '2026-12-27T10:00:00Z' }],
      working: [],
    }, { rowPosts });
    live.frame(0);
    const block = scene.children.find((c) => Math.hypot(c.position.x - debateAt(0).x, c.position.z - debateAt(0).z) < 0.01);
    const judgeColor = () => { const sol = built.filter((r) => isUnder(block, r.root)).find(isSolomon); return sol ? looks[built.indexOf(sol)].color : null; };
    expect(judgeColor()).toBe(UNKNOWN_AGENT);
    showRowAgents({ coder: 'claude', reviewer: 'codex', solomon: 'agy' });
    live.frame(100);
    expect(judgeColor()).toBe(accentOf('agy'));
  });
});
