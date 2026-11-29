// KJC-TSK-1850 (the maintainer, 2026-11-28, again 2026-11-29): "sigo viendo al reviewer en la fila con
// forma de karajan... era muñeco de IA (codex en este caso). Y sigo sin ver a Solomon (que sería muñeco
// IA de agy)". Karajan's look is only for governance: the review post shows the reviewer's agent figure,
// and Solomon's agent figure has its own post right after it.
import { describe, expect, it } from 'vitest';

import { POST, ROW_POSTS, STATIONS, postX } from '../public/stage/layout.js';
import { rowAgents } from '../public/stage/row-agents.js';

describe('the agents of the row of posts', () => {
  it('Solomon has a post right after the review, the pieces keep their order', () => {
    const at = STATIONS.indexOf('review') + 1;
    expect(ROW_POSTS).toEqual([...STATIONS.slice(0, at), 'solomon', ...STATIONS.slice(at)]);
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

  it('without a panel no agent stands in the row', () => {
    expect(rowAgents(null)).toEqual({});
    expect(rowAgents({ coder: 'claude' })).toEqual({});
  });
});
