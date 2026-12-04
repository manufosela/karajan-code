// KJC-TSK-1405 (ADR 0046): what kj stage shows on open, per project.
import { Router } from 'express';

import { getKjHome } from '../../db-paths.js';
import { lanePipelines } from '../../lane-pipeline.js';
import { laneUnreads } from '../../lane-unread.js';
import { readAvatar, saveAvatar } from '../../stage-avatar.js';
import { requestProjectDir } from '../../project-dir.js';
import { sessionAccounts, withAccounts } from '../../session-accounts.js';
import { ownLogin } from '../../room/rooms.js';
import { stageMap, stageSummary } from '../../stage-map.js';
import { laneStates } from '../../stage-state.js';
import { withTeam } from '../../stage-team.js';

const router = Router();

/** GET /api/stage/state?project=<slug> - the last denial, verdict and seal. */
router.get('/stage/state', async (req, res) => {
  let dir;
  try { dir = requestProjectDir(req.query.project); } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (!dir) {
    res.status(400).json({ error: 'the stage needs a project: /api/stage/state?project=<slug>' });
    return;
  }
  res.set('Cache-Control', 'no-store');
  // HU-4029: the pipeline of each lane's open pull request, read from gh without holding the server.
  const pipelines = await lanePipelines(dir);
  // KJC-TSK-1432 (ADR 0048): every lane; the main checkout's state stays at the top until the scene draws the lanes.
  // KJC-TSK-1564 (ADR 0056): and the teammates' cards in progress, lanes of the same factory.
  // HU-4211: and the unread link messages that wait for each lane.
  const unread = await laneUnreads(dir);
  const states = laneStates(dir, { readers: { pipeline: ({ dir: laneDir }) => pipelines.get(laneDir) ?? null, unread: ({ dir: laneDir }) => unread.get(laneDir) ?? null } });
  // KJC-TSK-1865: each session at work carries its Claude account, for the lane's plate.
  const lanes = withTeam(dir, withAccounts(states, sessionAccounts()));
  const main = Object.fromEntries(Object.entries(lanes[0]).filter(([key]) => key !== 'lane'));
  res.json({ ...main, lanes });
});

/** GET/PUT /api/stage/me - KJC-TSK-1565 (ADR 0056): this person's avatar, an emblem and a colour per role. */
router.get('/stage/me', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  // KJC-TSK-1597: and the own GitHub login, which names the own host in the scene.
  res.json({ ...readAvatar(getKjHome()), login: ownLogin() });
});
router.put('/stage/me', (req, res) => {
  try { res.json(saveAvatar(getKjHome(), req.body)); } catch (err) { res.status(500).json({ error: err.message }); }
});

/** GET /api/stage/map - KJC-TSK-1446 (ADR 0049): every factory of the user with the state of its lanes. */
router.get('/stage/map', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(stageMap()); } catch (err) { res.status(500).json({ error: err.message }); }
});

// KJC-TSK-1652: what the projects panel shows of every factory, light enough to ask for every 30 s.
router.get('/stage/summary', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(stageSummary()); } catch (err) { res.status(500).json({ error: err.message }); }
});

export default router;
