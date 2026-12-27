// HU-6192: a click on a notebook debate opens all of it to read: its contract when signed, then every
// round with every turn. A native <dialog> (Escape closes it), as the task wall (wall-panel.js).
import { accentOf } from './agent-colours.js';
import { debateLook } from './debate.js';
import { el } from './wall-panel.js';

const KINDS = [['use_cases', 'Use cases'], ['corner_cases', 'Corner cases'], ['security', 'Security'], ['rules', 'Rules']];
const hex = (colour) => `#${colour.toString(16).padStart(6, '0')}`;

/** The `items` under their kind's label, in the notebook's order of kinds; the kinds without items left out. */
const byKind = (items) => KINDS.map(([kind, label]) => [label, items.filter((item) => item.kind === kind)])
  .filter(([, here]) => here.length)
  .map(([label, here]) => el('div', { className: 'debate-kind' }, el('strong', { textContent: label }),
    el('ul', {}, ...here.map(({ text }) => el('li', { textContent: text })))));

/** The agent's name in its colour, as the governance card shows it. */
function agentName(agent) {
  const name = el('strong', { textContent: agent });
  name.style.color = hex(accentOf(agent));
  return name;
}

/** One turn: its role, its agent and model, whether it agrees, and what it added. */
function turnOf({ role, agree, items = [] }, panel) {
  const seat = panel.find((p) => p.role === role);
  const who = seat ? [' · ', agentName(seat.agent), seat.model ? ` · ${seat.model}` : ''] : [];
  return el('li', { className: 'debate-turn' },
    el('div', {}, role, ...who, ` · ${agree ? 'Agrees' : 'Does not agree yet'}`),
    ...byKind(items));
}

/** The contract first, when it has one; then every round, or that nobody has spoken yet. */
function bodyOf(debate) {
  const contract = debate.contract ?? [];
  const parts = contract.length ? [el('section', { className: 'debate-part' }, el('h3', { textContent: 'Contract' }), ...byKind(contract))] : [];
  if (debate.rounds.every((round) => !round.length)) return [...parts, el('p', { textContent: 'Nobody has spoken yet.' })];
  return [...parts, ...debate.rounds.flatMap((round, r) => (round.length ? [el('section', { className: 'debate-part' },
    el('h3', { textContent: `Round ${r + 1}` }),
    el('ol', { className: 'debate-turns' }, ...round.map((turn) => turnOf(turn, debate.panel))))] : []))];
}

/** Mounts the panel on `dialog`; answers `open({ lane, title, debate })`, which shows that debate whole. */
export function mountDebatePanel({ dialog }) {
  const close = () => dialog.close();
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  return ({ lane, title, debate }) => {
    const button = el('button', { type: 'button', className: 'wall-close', textContent: 'Close' });
    button.addEventListener('click', close);
    const heading = el('h2', { id: 'debate-title', textContent: title ? `${debate.card} · ${title}` : debate.card });
    dialog.replaceChildren(el('div', { className: 'wall-top' }, heading, button),
      el('p', { className: 'debate-meta', textContent: `${debateLook(debate).title} · ${lane}` }),
      ...bodyOf(debate));
    dialog.showModal();
  };
}
