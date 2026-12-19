// KJC-TSK-0541: reading the plan JSONs, shared by the API routers and testable without Express.
// Every scan covers the canonical and the legacy plans roots (KJC-BUG-0059).
import fsp from 'node:fs/promises';
import path from 'node:path';

import { getHuBoardPlansDirs } from './db.js';

/** Async existence probe (KJC-TSK-0539: no sync fs in handlers). */
export const pathExists = (p) => fsp.access(p).then(() => true, () => false);

/**
 * mtime-keyed cache for parsed plan JSON (KJC-TSK-0539). The plan scans
 * used to re-read and re-parse every plan file on EVERY request; with N
 * plans and the board polling, that was O(N) parses per poll. The cache
 * serves the parsed object while the file's mtime is unchanged and
 * re-reads transparently when kj writes the plan.
 */
const planFileCache = new Map();
export async function readPlanCached(p) {
  const { mtimeMs } = await fsp.stat(p);
  const hit = planFileCache.get(p);
  if (hit && hit.mtimeMs === mtimeMs) return hit.plan;
  const plan = JSON.parse(await fsp.readFile(p, 'utf8'));
  planFileCache.set(p, { mtimeMs, plan });
  return plan;
}

/** An id is one plain path segment: no separators, no dot segments, no NUL, not empty. */
export const isPlainId = (id) =>
  typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !/[/\\\0]/.test(id);
export const isPlainProjectId = isPlainId;

/** True when `target` stays inside `root` (a name that merely starts with two dots is fine). */
export function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** `router.param` handler: 400 before any filesystem access when the id is not plain. */
export const requirePlainId = (_req, res, next, id) =>
  isPlainId(id) ? next() : res.status(400).json({ error: 'invalid id' });

/** Every readable plan JSON of a project; an unreadable file is skipped. */
export async function* projectPlans(projectId) {
  if (!isPlainProjectId(projectId)) return;
  for (const root of getHuBoardPlansDirs()) {
    const plansDir = path.join(root, projectId);
    if (!isInside(root, plansDir)) continue;
    if (!(await pathExists(plansDir))) continue;
    for (const f of (await fsp.readdir(plansDir)).filter((n) => n.endsWith('.json'))) {
      let plan;
      try {
        plan = await readPlanCached(path.join(plansDir, f));
      } catch {
        continue;
      }
      yield plan;
    }
  }
}

/** The path of `plan-<planId>.json` under any project of any plans root, or null. */
export async function findPlanFile(planId) {
  if (!isPlainId(planId)) return null;
  for (const plansRoot of getHuBoardPlansDirs()) {
    if (!(await pathExists(plansRoot))) continue;
    for (const projSlug of await fsp.readdir(plansRoot)) {
      const candidate = path.join(plansRoot, projSlug, `plan-${planId}.json`);
      if (isInside(plansRoot, candidate) && (await pathExists(candidate))) return candidate;
    }
  }
  return null;
}
