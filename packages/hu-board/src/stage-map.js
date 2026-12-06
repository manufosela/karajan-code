/**
 * What the projects panel of kj stage reads, one entry per project of the user. KJC-TSK-1652: the
 * light summary, read from the lanes' traces alone. KJC-BUG-0705: the map of every factory is gone
 * (no 3D map on the stage page, no endpoint for it), so only this summary is left.
 */
import { basename } from 'node:path';

import { getProjects } from './db.js';
import { projectDirForSlug } from './project-dir.js';
import { sessionAccounts } from './session-accounts.js';
import { laneStates } from './stage-state.js';

const withDefaults = ({ projects, dirOf, lanesOf }) => ({
  projects: projects ?? getProjects(),
  dirOf: dirOf ?? projectDirForSlug,
  lanesOf: lanesOf ?? laneStates,
});

const factories = ({ projects, dirOf }) => projects
  .filter((p) => !p.is_test)
  .flatMap((p) => {
    const dir = dirOf(p.id);
    return dir ? [{ project: p.id, dir }] : [];
  });

/**
 * KJC-TSK-1652 (the maintainer, 2026-11-16): "it overloads the browser… and I see the amber numbers
 * once the notices are resolved". What the projects panel shows of each factory, read from its lanes'
 * traces alone (no git, no pipelines, no teammates): who works and whether it waits, the cards'
 * status, the pending notices. Light enough for the panel to ask for it again and again.
 */
export function stageSummary(options = {}) {
  const deps = withDefaults(options);
  const light = { branchOf: () => null, readers: {} };
  // KJC-TSK-1862: and the Claude account of each session it knows, read once per summary.
  const accounts = options.accounts ?? sessionAccounts();
  const seat = ({ role, waiting, id }) => ({ role, ...(waiting ? { waiting } : {}), ...(accounts.has(id) ? { account: accounts.get(id) } : {}) });
  return factories(deps).map(({ project, dir }) => ({
    project,
    name: basename(dir),
    // KJC-TSK-1718: with each agent's role and the lane's kaRAGan, for the census over the panel.
    lanes: deps.lanesOf(dir, light).map(({ lane, working = [], cards = [], mail = 0, rag = null }) => ({
      lane,
      rag,
      working: working.map(seat),
      cards: cards.map(({ id, status, at, lane: home }) => ({ id, status, at, lane: home })),
      mail,
    })),
  }));
}
