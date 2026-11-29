// KJC-TSK-1840 (the maintainer, 2026-11-28: "Podríamos tener en stage a parte de los modelos, el %
// de cuota, semanal y mensual"; "1 del proveedor, nada más, y enseñar el gasto de la semana y mes si
// no"): under each agent of the governance card, its quota as its provider reports it, or its week's
// and month's spend. Pure: main.js fetches /api/quota and draws it.
import { describe, expect, it } from 'vitest';

import { panelCells, quotaLine } from '../public/stage/governance-card.js';

const codex = { agent: 'codex', readings: [{ agent: 'codex', window: 'week', usedPercent: 4, resetsAt: 1 }, { agent: 'codex', window: '5h', usedPercent: 12, resetsAt: 1 }] };
const claude = { agent: 'claude', spend: { week: { calls: 231, costUsd: 247.297 }, month: { calls: 251, costUsd: 262.057 } } };
const agy = { agent: 'agy', spend: { week: { calls: 3, costUsd: null }, month: { calls: 9, costUsd: null } } };

describe('the quota under each agent', () => {
  it('shows the provider\'s windows, shortest first, as it reports them', () => {
    expect(quotaLine(codex)).toBe('5h 12% · week 4%');
  });

  it('shows the week\'s and the month\'s spend for an agent whose provider reports none', () => {
    expect(quotaLine(claude)).toBe('week $247.30 · month $262.06');
  });

  it('counts the calls when no cost was reported, never a guessed figure', () => {
    expect(quotaLine(agy)).toBe('week 3 calls · month 9 calls');
    expect(quotaLine(undefined)).toBeNull();
  });

  it('puts each agent\'s line in its cell of the governance card', () => {
    const cells = panelCells({ coder: 'claude', reviewer: 'codex', solomon: 'gemini' }, [codex, claude]);
    expect(cells.map((c) => [c.agent, c.quota])).toEqual([
      ['claude', 'week $247.30 · month $262.06'],
      ['codex', '5h 12% · week 4%'],
      ['gemini', null],
    ]);
  });
});
