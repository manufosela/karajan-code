// HU-6184: the conversation panel (kj go --window) must not cover the buttons
// the guided tour points at, whether opened before the tour starts or created
// afterwards when /api/terminal/start answers late, and closing the tour must
// restore an open panel with its conversation and terminal size while leaving a
// user-hidden panel hidden.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const requireCjs = createRequire(import.meta.url);
const driverIifeSrc = readFileSync(
  join(dirname(requireCjs.resolve('driver.js')), 'driver.js.iife.js'),
  'utf8',
);
const readPublic = (rel) =>
  readFileSync(fileURLToPath(new URL(`../public/${rel}`, import.meta.url)), 'utf8');

const tourSrc = readPublic('utils/board-tour.js');
const terminalPanelSrc = readPublic('utils/terminal-panel.js');
const stylesCss = readPublic('styles.css');

function readQuotedEnd(src, start) {
  const quote = src[start];
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === '\\') { i += 2; continue; }
    if (src[i] === quote) return i + 1;
    i += 1;
  }
  return src.length;
}

function stripCssComments(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    if (css[i] === '"' || css[i] === "'") {
      const end = readQuotedEnd(css, i);
      out += css.slice(i, end);
      i = end;
    } else if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 2;
    } else {
      out += css[i];
      i += 1;
    }
  }
  return out;
}

function splitTopLevel(text, sep) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (ch === '"' || ch === "'") { i = readQuotedEnd(text, i); continue; }
    if (ch === '(') paren += 1;
    else if (ch === ')' && paren > 0) paren -= 1;
    else if (ch === '[') bracket += 1;
    else if (ch === ']' && bracket > 0) bracket -= 1;
    else if (ch === sep && paren === 0 && bracket === 0) {
      const item = text.slice(start, i).trim();
      if (item) parts.push(item);
      start = i + 1;
    }
    i += 1;
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseDeclarations(text) {
  const decls = new Map();
  for (const decl of splitTopLevel(text, ';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim().toLowerCase().replace(/\s+/g, ' ');
    if (prop) decls.set(prop, val);
  }
  return decls;
}

function parseTopLevelCssRules(rawCss) {
  const css = stripCssComments(rawCss);
  const rules = [];
  for (let i = 0; i < css.length;) {
    while (i < css.length && /\s/.test(css[i])) i += 1;
    const preludeStart = i;
    while (i < css.length && css[i] !== ';' && css[i] !== '{') {
      i = (css[i] === '"' || css[i] === "'") ? readQuotedEnd(css, i) : i + 1;
    }
    if (i >= css.length || css[i] === ';') { i += 1; continue; }

    const prelude = css.slice(preludeStart, i).trim();
    const bodyStart = ++i;
    let depth = 1;
    while (i < css.length && depth > 0) {
      if (css[i] === '"' || css[i] === "'") { i = readQuotedEnd(css, i); continue; }
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    if (!prelude || prelude.startsWith('@')) continue;
    rules.push({
      selectors: splitTopLevel(prelude, ',').map((s) => s.replace(/\s+/g, ' ')),
      declarations: parseDeclarations(css.slice(bodyStart, i - 1)),
    });
  }
  return rules;
}

function readDriverActiveBodyClass() {
  const scanCalls = (prefix) => {
    const calls = [];
    for (let pos = 0; ;) {
      const idx = driverIifeSrc.indexOf(prefix, pos);
      if (idx === -1) break;
      let i = idx + prefix.length;
      let depth = 1;
      const literals = [];
      while (i < driverIifeSrc.length && depth > 0) {
        const ch = driverIifeSrc[i];
        if (ch === '"' || ch === "'" || ch === '`') {
          const end = readQuotedEnd(driverIifeSrc, i);
          if (depth === 1) literals.push(driverIifeSrc.slice(i + 1, end - 1));
          i = end;
          continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        i += 1;
      }
      calls.push({ context: driverIifeSrc.slice(Math.max(0, idx - 80), idx), literals });
      pos = i;
    }
    return calls;
  };
  const addCalls = scanCalls('document.body.classList.add(');
  const removeCalls = scanCalls('document.body.classList.remove(');
  const activeClass = addCalls.find((c) => !/allowScroll/.test(c.context))?.literals[0] ?? null;
  return { activeClass, removedClasses: removeCalls.flatMap((c) => c.literals) };
}

function findPanelTourRules(css, bodyClass, panelId) {
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^(?:body)?\\.${escRe(bodyClass)}(?:\\s*>\\s*|\\s+)#${escRe(panelId)}$`);
  return parseTopLevelCssRules(css).filter((rule) => rule.selectors.some((sel) => pattern.test(sel)));
}

const isHiddenVis = (rule) =>
  rule.declarations.get('visibility')?.replace(/\s*!important$/i, '').trim() === 'hidden';

function loadBoardScripts({ windowSearch = '', fetchImpl = null, activeBodyClass = 'driver-active' } = {}) {
  const store = new Map();
  const bodyClasses = new Set();
  const bodyChildren = [];
  const docListeners = new Map();
  const errors = [];
  const terminals = [];
  const sockets = [];
  let activeTour = null;

  const makePanel = () => {
    const listeners = new Map();
    const termBox = { clientWidth: 640, clientHeight: 360 };
    const btn = (name) => ({
      addEventListener: (evt, fn) => listeners.set(`${name}:${evt}`, fn),
      click: () => listeners.get(`${name}:click`)?.(),
    });
    const hideBtn = btn('hide');
    const endBtn = btn('end');
    const el = {
      id: '',
      innerHTML: '',
      style: { cssText: '', display: 'flex' },
      removed: false,
      remove() { el.removed = true; },
      querySelector: (sel) => ({ '#conv-term': termBox, '#conv-hide': hideBtn, '#conv-end': endBtn }[sel] ?? null),
      triggerHide: () => hideBtn.click(),
    };
    return el;
  };

  class FakeTerminal {
    constructor(opts) { this.opts = opts; this.resizes = []; terminals.push(this); }
    open(el) { this.openedOn = el; }
    write() {}
    onData() {}
    resize(cols, rows) { this.resizes.push({ cols, rows }); }
    focus() { this.focused = true; }
  }

  class FakeWebSocket {
    static OPEN = 1;
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = FakeWebSocket.OPEN;
      this.closed = false;
      sockets.push(this);
    }
    send() {}
    close() { this.closed = true; }
  }

  const ctx = {
    document: {
      body: {
        classList: {
          add: (...cls) => cls.forEach((c) => bodyClasses.add(c)),
          remove: (...cls) => cls.forEach((c) => bodyClasses.delete(c)),
          contains: (c) => bodyClasses.has(c),
        },
        appendChild: (el) => bodyChildren.push(el),
      },
      createElement: (tag) => (tag === 'section' ? makePanel() : {}),
      querySelector: (sel) => (sel === '#help-btn' ? { offsetParent: {} } : null),
      addEventListener: (evt, fn) => docListeners.set(evt, fn),
    },
    window: {
      driver: {
        js: {
          driver: (config) => ({
            drive: () => {
              bodyClasses.add(activeBodyClass);
              activeTour = {
                destroy: () => { bodyClasses.delete(activeBodyClass); config.onDestroyed?.(); },
              };
            },
          }),
        },
      },
      addEventListener: () => {},
    },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    location: { protocol: 'http:', host: '127.0.0.1:4000', search: windowSearch },
    fetch: fetchImpl ?? (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ termId: 'MARKER_TERM_1', token: 'MARKER_CONV_1' }),
    })),
    Terminal: FakeTerminal,
    WebSocket: FakeWebSocket,
    URLSearchParams,
    scopedProjectSlug: null,
    esc: (s) => String(s),
    maggleText: (_k, fallback) => fallback,
    showError: async (msg) => { errors.push(msg); },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(tourSrc, ctx);
  vm.runInContext(terminalPanelSrc, ctx);

  return { ctx, bodyClasses, bodyChildren, docListeners, errors, terminals, sockets, getActiveTour: () => activeTour };
}

describe('guided tour vs conversation panel (HU-6184)', () => {
  it('hides the panel via styles.css using the driver.js body class and terminal-panel.js id without display or !important inline overrides', async () => {
    const { activeClass, removedClasses } = readDriverActiveBodyClass();
    expect(activeClass).toBeTruthy();
    expect(removedClasses).toContain(activeClass);

    const env = loadBoardScripts({ windowSearch: '?window=1', activeBodyClass: activeClass });
    await env.docListeners.get('DOMContentLoaded')?.();
    await new Promise((r) => setTimeout(r, 0));

    expect(env.errors).toEqual([]);
    expect(env.bodyChildren).toHaveLength(1);
    const panel = env.bodyChildren[0];
    expect(panel.id).toBeTruthy();

    const inlineDecls = parseDeclarations(panel.style.cssText);
    expect(inlineDecls.has('visibility')).toBe(false);
    expect([...inlineDecls.values()].some((v) => v.includes('!important'))).toBe(false);

    const matchingRules = findPanelTourRules(stylesCss, activeClass, panel.id);
    expect(matchingRules.length).toBeGreaterThan(0);
    expect(matchingRules.some(isHiddenVis)).toBe(true);
    expect(matchingRules.every((r) => !r.declarations.has('display'))).toBe(true);
    expect(matchingRules.every((r) => r.declarations.get('pointer-events') !== 'auto')).toBe(true);
  });

  it('keeps a late-created panel hidden when the tour is already running until the tour ends', async () => {
    const { activeClass } = readDriverActiveBodyClass();
    let resolveStart;
    const delayedFetch = () => new Promise((resolve) => { resolveStart = resolve; });

    const env = loadBoardScripts({ fetchImpl: delayedFetch, activeBodyClass: activeClass });
    expect(env.ctx.maybeStartFirstTour()).toBe(true);
    expect(env.bodyClasses.has(activeClass)).toBe(true);

    const opening = env.ctx.openConversationPanel();
    resolveStart({
      ok: true,
      status: 200,
      json: async () => ({ termId: 'MARKER_TERM_LATE', token: 'MARKER_CONV_LATE' }),
    });
    await opening;

    const panel = env.bodyChildren[0];
    expect(panel).toBeDefined();
    expect(env.bodyClasses.has(activeClass)).toBe(true);
    expect(panel.style.display).toBe('flex');
    expect(parseDeclarations(panel.style.cssText).has('visibility')).toBe(false);

    const matchingRules = findPanelTourRules(stylesCss, activeClass, panel.id);
    expect(matchingRules.length).toBeGreaterThan(0);
    expect(matchingRules.some(isHiddenVis)).toBe(true);

    env.getActiveTour().destroy();
    expect(env.bodyClasses.has(activeClass)).toBe(false);
    expect(panel.style.display).toBe('flex');
  });

  it('restores an open panel with the same conversation and terminal dimensions when the tour ends', async () => {
    const { activeClass } = readDriverActiveBodyClass();
    const env = loadBoardScripts({ activeBodyClass: activeClass });
    await env.ctx.openConversationPanel();

    const panel = env.bodyChildren[0];
    const ws = env.sockets[0];
    const term = env.terminals[0];
    ws.onopen();

    expect(ws.url).toContain('termId=MARKER_TERM_1');
    expect(term.resizes.at(-1)).toEqual({ cols: 80, rows: 20 });

    env.ctx.startBoardTour();
    expect(env.bodyClasses.has(activeClass)).toBe(true);
    env.getActiveTour().destroy();

    expect(env.bodyClasses.has(activeClass)).toBe(false);
    expect(panel.removed).toBe(false);
    expect(panel.style.display).toBe('flex');
    expect(ws.closed).toBe(false);
    expect(env.sockets).toHaveLength(1);
    expect(env.terminals).toHaveLength(1);
    expect(parseDeclarations(panel.style.cssText).get('width')).toBe('min(720px, 55vw)');

    const matchingRules = findPanelTourRules(stylesCss, activeClass, panel.id);
    expect(matchingRules.length).toBeGreaterThan(0);
    expect(matchingRules.every((r) => !r.declarations.has('display'))).toBe(true);
  });

  it('keeps a user-hidden panel hidden after the tour ends', async () => {
    const { activeClass } = readDriverActiveBodyClass();
    const env = loadBoardScripts({ activeBodyClass: activeClass });
    await env.ctx.openConversationPanel();

    const panel = env.bodyChildren[0];
    panel.triggerHide();
    expect(panel.style.display).toBe('none');

    env.ctx.maybeStartFirstTour();
    expect(env.bodyClasses.has(activeClass)).toBe(true);
    env.getActiveTour().destroy();

    expect(env.bodyClasses.has(activeClass)).toBe(false);
    expect(panel.style.display).toBe('none');

    const matchingRules = findPanelTourRules(stylesCss, activeClass, panel.id);
    expect(matchingRules.length).toBeGreaterThan(0);
    expect(matchingRules.every((r) => !r.declarations.has('display'))).toBe(true);
  });
});
