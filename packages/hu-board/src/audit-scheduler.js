/**
 * HU-5366 (owner, 5-dec): the board audits its projects itself, locally, one at a time and only
 * when the machine is idle: monthly the full audit with the AI review, weekly the deterministic one.
 */
import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { availableParallelism, loadavg } from 'node:os';
import { join } from 'node:path';

import { sweepTargets } from './lane-sweeper.js';
import { KJ_CLI } from './command-runner.js';

/** Every kept report of a project (the newest full one survives retention); only a missing dir means none, null when it cannot be read. */
export async function keptReports(projectDir) {
  const dir = join(projectDir, '.karajan', 'audit-reports');
  const names = await readdir(dir).catch((err) => (err.code === 'ENOENT' ? [] : null));
  return names && Promise.all(names.filter((n) => /^audit-.+\.json$/.test(n)).map(async (n) => JSON.parse(await readFile(join(dir, n), 'utf8'))));
}

export const AUDIT_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const AUDIT_TIMEOUT_MS = 30 * 60 * 1000;
const ARGS = { full: ['--yes'], deterministic: ['--deterministic-only'] };

/** The audit a project is due, from its reports: 'full', 'deterministic' or null. */
export function auditDue(reports, now) {
  const within = (days, r) => now - Date.parse(r.at) < days * DAY_MS;
  if (!reports.some((r) => r.mode === 'full' && within(30, r))) return 'full';
  return reports.some((r) => within(7, r)) ? null : 'deterministic';
}

/** Runs kj audit in the project as a child, no shell, output discarded; resolves with the exit code or signal. */
export const runAudit = (dir, mode) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [KJ_CLI, 'audit', ...ARGS[mode]], { cwd: dir, stdio: 'ignore', timeout: AUDIT_TIMEOUT_MS });
  child.on('error', reject);
  child.on('close', (code, signal) => resolve(code ?? signal));
});

/** The targets starting after the last one tried, so one project never starves the rest. */
const rotated = (dirs, last) => { const i = dirs.indexOf(last) + 1; return [...dirs.slice(i), ...dirs.slice(0, i)]; };

/** One tick: when idle, the next due target in rotation gets its one audit; a project whose audit failed rests 24 h. */
export function createAuditTick({ targets = () => sweepTargets({ requireLanes: false }), run = runAudit, reports = keptReports, now = Date.now, load = () => loadavg()[0], cpus = availableParallelism(), log = console } = {}) {
  const failedAt = new Map(), warned = new Set(); let lastTried = null;
  const unreadable = (dir, err) => { if (!warned.has(dir)) { log.warn(`[audit-scheduler] ${dir}: skipped, ${err.message}`); warned.add(dir); } return null; };
  const dueMode = (dir) => reports(dir).then((r) => r ?? Promise.reject(new Error('its audit reports directory could not be read')))
    .then((r) => auditDue(r, now()), (err) => unreadable(dir, err));
  const audit = async (dir, mode) => {
    lastTried = dir; log.log(`[audit-scheduler] ${dir}: ${mode} audit started`);
    const exit = await run(dir, mode).catch((err) => err.message);
    if (exit === 0) failedAt.delete(dir); else failedAt.set(dir, now());
    log.log(`[audit-scheduler] ${dir}: ${mode} audit ended, exit ${exit}`);
  };
  const auditFirstDue = async () => {
    for (const dir of rotated(targets(), lastTried)) {
      const mode = now() - (failedAt.get(dir) ?? -Infinity) < DAY_MS ? null : await dueMode(dir);
      if (mode) return audit(dir, mode);
    }
  };
  let running = null;
  return () => {
    if (running || load() >= cpus / 2) return running;
    running = auditFirstDue().catch((err) => log.warn(`[audit-scheduler] skipped: ${err.message}`)).finally(() => { running = null; });
    return running;
  };
}

const scheduleOff = (env) => String(env.KJ_AUDIT_SCHEDULE ?? '').trim().toLowerCase() === 'off' || Boolean(env.VITEST);

/** Ticks now and every `everyMs`; off with KJ_AUDIT_SCHEDULE=off and under the test runner. Returns the stop. */
export function startAuditScheduler({ env = process.env, everyMs = AUDIT_EVERY_MS, log = console, ...deps } = {}) {
  if (scheduleOff(env)) { log.log('[audit-scheduler] off'); return () => {}; }
  const tick = createAuditTick({ log, ...deps }); tick();
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
