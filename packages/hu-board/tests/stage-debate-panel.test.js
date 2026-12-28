// HU-6192: debate-panel.js — native modal dialog to read a notebook debate in full.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { debateLook } from '../public/stage/debate.js';
import { mountDebatePanel } from '../public/stage/debate-panel.js';

const PANEL = [{ role: 'tester', agent: 'codex', model: null }, { role: 'coder', agent: 'claude', model: 'MARKER_OPUS' }, { role: 'reviewer', agent: 'agy', model: 'MARKER_PRO' }];

function fakeDom() {
  const htmlCalls = [];
  const createNode = (tag) => {
    const listeners = new Map(), attrs = new Map();
    return {
      tagName: tag.toUpperCase(), parentNode: null, childNodes: [], style: {}, dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      open: false, showModalCalls: 0, closeCalls: 0, _listeners: listeners,
      get children() { return this.childNodes.filter((c) => c.tagName); },
      get textContent() { return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(v) { this.childNodes = v === '' || v === null || v === undefined ? [] : [String(v)]; },
      get innerHTML() { return ''; }, set innerHTML(v) { htmlCalls.push(['innerHTML', v]); },
      get outerHTML() { return ''; }, set outerHTML(v) { htmlCalls.push(['outerHTML', v]); },
      insertAdjacentHTML(pos, html) { htmlCalls.push(['insertAdjacentHTML', pos, html]); },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); },
      getAttribute(k) { return attrs.get(k) ?? (k === 'id' ? this.id : k === 'class' ? this.className : null) ?? null; },
      append(...items) {
        for (const item of items) {
          if (item === null || item === undefined) continue;
          if (typeof item === 'object' && item.tagName) item.parentNode = this;
          this.childNodes.push(typeof item === 'object' && item.tagName ? item : String(item));
        }
      },
      appendChild(item) { this.append(item); return item; },
      replaceChildren(...items) { this.childNodes = []; this.append(...items); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      dispatchEvent(event) {
        const ev = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
        for (let cur = this; cur; cur = cur.parentNode) {
          for (const fn of cur._listeners.get(ev.type) ?? []) fn(ev);
          if (ev.type === 'click') cur.onclick?.(ev);
        }
        return ev;
      },
      showModal() { this.open = true; this.showModalCalls += 1; }, close() { this.open = false; this.closeCalls += 1; },
    };
  };
  return { htmlCalls, dialog: createNode('dialog'), doc: { createElement: createNode, createTextNode: (t) => String(t) } };
}

const walk = (node, out = []) => { if (!node || typeof node === 'string') return out; out.push(node); for (const c of node.childNodes) walk(c, out); return out; };

let dom;
beforeEach(() => { dom = fakeDom(); vi.stubGlobal('document', dom.doc); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('mountDebatePanel', () => {
  it('opens a modal dialog with heading, look title with lane, all rounds and turns, and closes by Close, Escape and backdrop', () => {
    const debate = {
      card: 'HU-2', panel: PANEL, state: 'debating', turn: 'coder', ended: null, contract: [],
      rounds: [
        [
          { role: 'tester', agree: false, items: [{ kind: 'use_cases', text: 'MARKER_UC_1' }, { kind: 'corner_cases', text: 'MARKER_CC_1' }] },
          { role: 'coder', agree: false, items: [{ kind: 'security', text: 'MARKER_SEC_1' }, { kind: 'rules', text: 'MARKER_RULE_1' }] },
          { role: 'reviewer', agree: true, items: [] },
        ],
        [{ role: 'tester', agree: true, items: [] }],
      ],
    };
    const open = mountDebatePanel({ dialog: dom.dialog });
    open({ lane: 'feat/hu-2', title: 'MARKER_TITLE', debate });

    const nodes = walk(dom.dialog), heading = nodes.find((n) => n.tagName === 'H2');
    const html = readFileSync(new URL('../public/stage.html', import.meta.url), 'utf8');
    const labelledBy = /<dialog\b[^>]*\bid="stage-debate-panel"[^>]*\baria-labelledby="([^"]+)"/.exec(html)?.[1]
      ?? /<dialog\b[^>]*\baria-labelledby="([^"]+)"[^>]*\bid="stage-debate-panel"/.exec(html)?.[1];
    const full = dom.dialog.textContent, lookTitle = debateLook(debate).title;
    const metaLine = nodes.find((n) => n !== dom.dialog && n !== heading && n.textContent.includes(lookTitle) && n.textContent.includes('feat/hu-2'));

    expect([dom.dialog.open, dom.dialog.showModalCalls]).toEqual([true, 1]);
    expect(heading?.textContent.includes('HU-2') && heading?.textContent.includes('MARKER_TITLE')).toBe(true);
    expect(heading?.id && heading?.id === labelledBy).toBe(true);
    expect(metaLine).toBeDefined();
    expect(full).not.toContain('Contract');
    expect(full.indexOf('Round 1')).toBeGreaterThan(-1);
    expect(full.indexOf('Round 2')).toBeGreaterThan(full.indexOf('Round 1'));
    expect(['tester', 'codex', 'coder', 'claude', 'MARKER_OPUS', 'reviewer', 'agy', 'MARKER_PRO', 'Does not agree yet', 'Agrees'].every((s) => full.includes(s))).toBe(true);
    expect(full).not.toMatch(/null|undefined/);
    for (const [label, item] of [['Use cases', 'MARKER_UC_1'], ['Corner cases', 'MARKER_CC_1'], ['Security', 'MARKER_SEC_1'], ['Rules', 'MARKER_RULE_1']]) {
      expect(full.indexOf(label) > -1 && full.indexOf(label) < full.indexOf(item)).toBe(true);
    }

    heading.dispatchEvent({ type: 'click' });
    expect(dom.dialog.open).toBe(true);

    const closeBtn = nodes.find((n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'Close');
    expect(closeBtn).toBeDefined();
    closeBtn.dispatchEvent({ type: 'click' });
    expect(dom.dialog.open).toBe(false);

    open({ lane: 'feat/hu-2', title: null, debate });
    const h2 = walk(dom.dialog).find((n) => n.tagName === 'H2')?.textContent ?? '';
    expect(h2.includes('HU-2') && !/null|undefined/.test(h2)).toBe(true);
    dom.dialog.dispatchEvent({ type: 'click' });
    expect(dom.dialog.open).toBe(false);

    open({ lane: 'feat/hu-2', title: 'MARKER_TITLE', debate });
    const esc = dom.dialog.dispatchEvent({ type: 'keydown', key: 'Escape' });
    const cancel = dom.dialog.dispatchEvent({ type: 'cancel' });
    expect(!dom.dialog.open || (!esc.defaultPrevented && !cancel.defaultPrevented)).toBe(true);
  });

  it('shows a signed contract before the rounds omitting empty kinds, and explains when nobody has spoken yet', () => {
    const signed = {
      card: 'HU-9', panel: PANEL, state: 'signed', turn: null, ended: 'signed',
      contract: [{ kind: 'use_cases', text: 'MARKER_C_UC' }, { kind: 'security', text: 'MARKER_C_SEC' }],
      rounds: [[{ role: 'tester', agree: true, items: [{ kind: 'rules', text: 'MARKER_TURN_RULE' }] }]],
    };
    const open = mountDebatePanel({ dialog: dom.dialog });
    open({ lane: 'main', title: 'MARKER_SIGNED', debate: signed });
    const text = dom.dialog.textContent, roundAt = text.indexOf('Round 1'), before = text.slice(0, roundAt);

    expect(roundAt).toBeGreaterThan(-1);
    expect(['Use cases', 'MARKER_C_UC', 'Security', 'MARKER_C_SEC'].every((s) => before.includes(s))).toBe(true);
    expect(before.includes('Corner cases') || before.includes('Rules')).toBe(false);
    expect(text.slice(roundAt)).toContain('MARKER_TURN_RULE');

    open({
      lane: 'main', title: 'MARKER_ALL_FOUR',
      debate: { ...signed, contract: [{ kind: 'use_cases', text: 'MARKER_A1' }, { kind: 'corner_cases', text: 'MARKER_A2' }, { kind: 'security', text: 'MARKER_A3' }, { kind: 'rules', text: 'MARKER_A4' }] },
    });
    const allContract = dom.dialog.textContent.slice(0, dom.dialog.textContent.indexOf('Round 1'));
    expect(['Use cases', 'Corner cases', 'Security', 'Rules', 'MARKER_A1', 'MARKER_A2', 'MARKER_A3', 'MARKER_A4'].every((s) => allContract.includes(s))).toBe(true);

    const empty = { card: 'HU-10', panel: PANEL, state: 'debating', turn: 'tester', ended: null, contract: [], rounds: [] };
    open({ lane: 'main', title: 'MARKER_EMPTY', debate: empty });
    expect(dom.dialog.textContent).toMatch(/nobody has spoken yet/i);
    expect(dom.dialog.textContent).not.toContain('Contract');
    open({ lane: 'main', title: 'MARKER_EMPTY', debate: { ...empty, rounds: [[]] } });
    expect(dom.dialog.textContent).toMatch(/nobody has spoken yet/i);
  });

  it('renders notebook texts containing HTML as plain text via textContent, never markup', () => {
    const xss = {
      title: '<img src=x onerror=alert(1)>MARKER_T', lane: '<b>MARKER_LANE</b>',
      model: '<svg onload=alert(1)>MARKER_M', contract: '<script>MARKER_SCRIPT</script>', item: '<a href="javascript:void(0)">MARKER_LINK</a>',
    };
    const debate = {
      card: 'HU-77', panel: [{ role: 'tester', agent: 'codex', model: xss.model }], state: 'signed', turn: null, ended: 'signed',
      contract: [{ kind: 'use_cases', text: xss.contract }],
      rounds: [[{ role: 'tester', agree: true, items: [{ kind: 'corner_cases', text: xss.item }] }]],
    };
    mountDebatePanel({ dialog: dom.dialog })({ lane: xss.lane, title: xss.title, debate });

    const tags = new Set(walk(dom.dialog).map((n) => n.tagName));
    expect(dom.htmlCalls).toEqual([]);
    expect(['IMG', 'SCRIPT', 'B', 'SVG', 'A'].some((t) => tags.has(t))).toBe(false);
    expect(Object.values(xss).every((v) => dom.dialog.textContent.includes(v))).toBe(true);
  });
});
