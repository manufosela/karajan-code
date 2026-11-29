// KJC-TSK-1840: GET /api/quota, each agent's quota as its provider reports it, or its week and
// month spend from kj's usage record.
import { Router } from 'express';
import os from 'node:os';
import path from 'node:path';
import { getKarajanHome } from 'karajan-core/paths';
import { readFileSync } from 'node:fs';
import { claudeReadings, latestCodexReadings, quotaReport } from '../quota.js';
import { readMonth } from './usage.js';

const router = Router();

// KJC-TSK-1840: claude's last report, kept by kj in <home>/quota/claude.json. Not JSON or absent: none.
function claudeFileReadings(home) {
  try {
    const kept = JSON.parse(readFileSync(path.join(home, 'quota', 'claude.json'), 'utf8'));
    return claudeReadings(kept?.info);
  } catch {
    return [];
  }
}

router.get('/', (req, res) => {
  try {
    const now = new Date();
    const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const home = getKarajanHome();
    const readings = [
      ...latestCodexReadings(path.join(codexHome, 'sessions')),
      ...claudeFileReadings(home),
    ];
    const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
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
