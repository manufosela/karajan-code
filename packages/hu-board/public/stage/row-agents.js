// KJC-TSK-1850 (the maintainer, 2026-11-28, again 2026-11-29): the agents that stand in the row of
// posts. The review post is the reviewer's agent figure and Solomon's agent figure stands beside it,
// each the agent acting in its role (a stand-in when there is one).

/** Which post shows which role of the panel. */
const POST_ROLES = Object.freeze({ review: 'reviewer', solomon: 'solomon' });

/** The agent acting in `role`: its stand-in when the panel has one, else the agent it names. */
const actingIn = (panel, role) => panel.substitutions?.[role]?.acting ?? panel[role];

/**
 * KJC-TSK-1852: the posts whose role has a worker on the floor (any workshop): their figure is out.
 * @param {Array<{ role?: string }> | undefined} working what agents-floor's working() returns
 * @returns {Set<string>}
 */
export function rowBusy(working) {
  return new Set(Object.entries(POST_ROLES)
    .filter(([, role]) => (working ?? []).some((w) => w.role === role))
    .map(([post]) => post));
}

/**
 * The agent figure of each post of the row the panel names: { review: { agent, role }, solomon: ... }.
 * A role the panel does not name is left out; without a panel, no post has one.
 * @param {{ reviewer?: string, solomon?: string, substitutions?: Record<string, { acting?: string }> } | null} panel
 * @returns {Record<string, { agent: string, role: string }>}
 */
export function rowAgents(panel) {
  if (!panel) return {};
  return Object.fromEntries(Object.entries(POST_ROLES)
    .map(([post, role]) => [post, { agent: actingIn(panel, role), role }])
    .filter(([, { agent }]) => typeof agent === 'string' && agent.length > 0));
}
