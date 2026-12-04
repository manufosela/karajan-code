// KJC-TSK-1850 (the maintainer, 2026-11-28, again 2026-11-29): "sigo viendo al reviewer en la fila con
// forma de karajan... era muñeco de IA (codex en este caso). Y sigo sin ver a Solomon (que sería muñeco
// IA de agy)". Karajan's look is only for governance: the review post shows the reviewer's agent figure,
// and Solomon's agent figure has its own post right after it. KJC-TSK-1852: a post is empty while its
// agent works in a workshop.
import { describe, expect, it } from 'vitest';

import { POST, ROW_POSTS, STATIONS, postX } from '../public/stage/layout.js';
import { rowAgents, rowBusy } from '../public/stage/row-agents.js';

describe('the agents of the row of posts', () => {
  it('Solomon has a post right after the review, the pieces keep their order', () => {
    // KJC-TSK-1869: TDD has no post at the back.
    // KJC-TSK-1875: nor Sonar; KJC-TSK-1873: the Sentinel, the Ledger and the Steward are on the lookout.
    const row = STATIONS.filter((id) => !['tdd', 'sonar', 'sentinel', 'ledger', 'steward'].includes(id));
    const at = row.indexOf('review') + 1;
    expect(ROW_POSTS).toEqual([...row.slice(0, at), 'solomon', ...row.slice(at)]);
    expect(postX('solomon') - postX('review')).toBeCloseTo(POST.spacing);
    expect(postX('gates') - postX('solomon')).toBeCloseTo(POST.spacing);
  });

  it('the review post is the reviewer agent and Solomon is the solomon agent of the panel', () => {
    expect(rowAgents({ coder: 'claude', reviewer: 'codex', solomon: 'agy' })).toEqual({
      review: { agent: 'codex', role: 'reviewer' },
      solomon: { agent: 'agy', role: 'solomon' },
    });
  });

  it('an agent standing in for another is the one shown', () => {
    const panel = { reviewer: 'codex', solomon: 'agy', substitutions: { reviewer: { declared: 'codex', acting: 'claude', reason: 'quota' } } };
    expect(rowAgents(panel).review).toEqual({ agent: 'claude', role: 'reviewer' });
  });

  // KJC-TSK-1852: one figure per agent at a time; while it works in a workshop, its post is empty.
  it('a post is busy while an agent of its role works in a workshop', () => {
    const working = [
      { agent: 'claude', role: 'host', lane: 'main' },
      { agent: 'codex', role: 'reviewer', lane: 'kj-stage' },
    ];
    expect([...rowBusy(working)]).toEqual(['review']);
    expect([...rowBusy([...working, { agent: 'agy', role: 'solomon', lane: 'main' }])].toSorted()).toEqual(['review', 'solomon']);
    expect(rowBusy([]).size).toBe(0);
    expect(rowBusy(undefined).size).toBe(0);
  });

  it('without a panel no agent stands in the row', () => {
    expect(rowAgents(null)).toEqual({});
    expect(rowAgents({ coder: 'claude' })).toEqual({});
  });
});
