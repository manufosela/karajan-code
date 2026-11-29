// KJC-TSK-1850: the governance panel kj resolves for a project, shared by the one-factory stage and the map.

/** The panel for `project`; null, with the reason logged, when there is none. */
export async function fetchPanel(project, token) {
  try {
    const res = await fetch(`/api/governance/panel?project=${encodeURIComponent(project)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const body = await res.json();
    if (!body.ok) console.warn(`kj stage: no governance panel: ${body.error}`);
    return body.ok ? body.panel : null;
  } catch (err) {
    console.warn(`kj stage: no governance panel: ${err.message}`);
    return null;
  }
}
