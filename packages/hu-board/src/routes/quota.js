// KJC-TSK-1840: GET /api/quota, each agent's quota as its provider reports it, or its week and
// month spend from kj's usage record.
import { Router } from 'express';
import os from 'node:os';
import path from 'node:path';
import { getKarajanHome } from 'karajan-core/paths';
import { latestCodexReadings, quotaReport } from '../quota.js';
import { readMonth } from './usage.js';

const router = Router();

router.get('/', (req, res) => {
  try {
    const now = new Date();
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const readings = latestCodexReadings(path.join(codexHome, 'sessions'));
    const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const home = getKarajanHome();
    const calls = [
      ...readMonth(home, previous.toISOString().slice(0, 7)),
      ...readMonth(home, now.toISOString().slice(0, 7)),
    ];
    res.json({ agents: quotaReport({ readings, calls, now }) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

export default router;
