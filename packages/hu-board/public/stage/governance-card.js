// KJC-TSK-1685 (decided by the maintainer on 2026-11-18): the governance panel kj resolves for the
// project, as a card on top of the stage: each role with its agent in the colour its robots wear,
// and the agent standing in for another, for whom and why. Pure: main.js draws it.
import { accentOf } from './workers.js';

const ROLES = [['coder', 'Coder'], ['reviewer', 'Reviewer'], ['solomon', 'Solomon']];
const REASONS = { quota: 'no quota' };
const hex = (colour) => `#${colour.toString(16).padStart(6, '0')}`;

const WINDOW_ORDER = ['5h', 'week', 'month'];
const rank = (window) => { const at = WINDOW_ORDER.indexOf(window); return at < 0 ? WINDOW_ORDER.length : at; };
const period = (name, { calls, costUsd }) => {
  const spent = costUsd === null ? `${calls} calls` : `$${costUsd.toFixed(2)}`;
  return `${name} ${spent}`;
};

/** KJC-TSK-1840: an agent's quota as its provider reports it, or its week's and month's spend; null without an entry. */
export function quotaLine(entry) {
  if (!entry) return null;
  if (entry.readings) {
    return [...entry.readings].sort((a, b) => rank(a.window) - rank(b.window))
      .map((r) => `${r.window} ${r.usedPercent}%`).join(' · ');
  }
  return `${period('week', entry.spend.week)} · ${period('month', entry.spend.month)}`;
}

/** The card's cells, one per role the panel names: { role, agent, colour, standIn, quota }. */
export function panelCells(panel, quota = null) {
  if (!panel) return [];
  const subs = panel.substitutions ?? {};
  return ROLES.filter(([key]) => panel[key] || subs[key]).map(([key, role]) => {
    const sub = subs[key];
    const agent = sub ? sub.acting : panel[key];
    const standIn = sub ? `for ${sub.declared}: ${REASONS[sub.reason] ?? sub.reason}` : null;
    return { role, agent, colour: hex(accentOf(agent)), standIn, ...(quota && { quota: quotaLine(quota.find((q) => q.agent === agent)) }) };
  });
}
