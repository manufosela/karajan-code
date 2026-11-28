// Each agent's quota as its provider reports it, window by window. Nothing is invented.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const NAMES = { 300: '5h', 10080: 'week', 43200: 'month' };
const CLAUDE_WINDOWS = { five_hour: '5h', seven_day: 'week' };

export const windowOf = (minutes) => NAMES[minutes] ?? `${minutes}m`;

export function codexReadings(line) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return [];
  }
  const limits = event?.payload?.rate_limits ?? event?.rate_limits;
  if (!limits) return [];
  return [limits.primary, limits.secondary]
    .filter(Boolean)
    .map((w) => ({ agent: 'codex', window: windowOf(w.window_minutes), usedPercent: w.used_percent, resetsAt: w.resets_at }));
}

export function claudeReadings(info) {
  return Object.entries(info?.unifiedWindows ?? {}).map(([key, w]) => ({
    agent: 'claude',
    window: CLAUDE_WINDOWS[key] ?? key,
    usedPercent: Math.round(w.utilization * 100),
    resetsAt: w.resetsAt,
  }));
}

function jsonlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return jsonlFiles(path);
    return entry.name.endsWith('.jsonl') ? [path] : [];
  });
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// A cost stays null while no call of the group reported one.
function spendOf(calls) {
  const costs = calls.map((c) => c.costUsd).filter((v) => typeof v === 'number');
  return { calls: calls.length, costUsd: costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : null };
}

// KJC-TSK-1840: an agent with provider readings gets only those; any other agent with calls this
// month (UTC) gets the week's (every call of the last 7 days) and the month's spend. Never a guessed percentage.
export function quotaReport({ readings, calls, now }) {
  const month = now.toISOString().slice(0, 7);
  const since = now.getTime() - WEEK_MS;
  const dated = calls.filter((c) => typeof c.ts === 'string');
  const monthCalls = dated.filter((c) => c.ts.slice(0, 7) === month);
  const weekCalls = dated.filter((c) => Date.parse(c.ts) >= since && Date.parse(c.ts) <= now.getTime());
  const withReadings = [...new Set(readings.map((r) => r.agent))];
  const spenders = [...new Set(monthCalls.map((c) => c.provider))].filter(
    (a) => !withReadings.includes(a),
  );
  const entries = [
    ...withReadings.map((agent) => ({ agent, readings: readings.filter((r) => r.agent === agent) })),
    ...spenders.map((agent) => ({
      agent,
      spend: {
        week: spendOf(weekCalls.filter((c) => c.provider === agent)),
        month: spendOf(monthCalls.filter((c) => c.provider === agent)),
      },
    })),
  ];
  return entries.toSorted((a, b) => a.agent.localeCompare(b.agent));
}

export function latestCodexReadings(root) {
  let files;
  try {
    files = jsonlFiles(root).map((path) => ({ path, mtime: statSync(path).mtimeMs }));
  } catch {
    return [];
  }
  if (files.length === 0) return [];
  const newest = files.reduce((a, b) => (b.mtime > a.mtime ? b : a));
  const lines = readFileSync(newest.path, 'utf8').split('\n');
  for (const line of lines.reverse()) {
    const readings = codexReadings(line);
    if (readings.length > 0) return readings;
  }
  return [];
}
