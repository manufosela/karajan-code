// HU-5365 — the latest kj audit of a project, read-only from <projectDir>/.karajan/audit-reports (404 for an unknown slug). GET /api/audit/:slug → { latest, runs } ; GET /api/audit/:slug/:stamp → that report.
import { Router } from "express";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { projectDirForSlug } from "../project-dir.js";
import { getProjects } from "../db.js";
const STAMP = /^[0-9A-Za-z-]+$/, REPORT = /^audit-([0-9A-Za-z-]+)\.json$/;
const readReport = async (dir, stamp) => ({ stamp, ...JSON.parse(await readFile(join(dir, `audit-${stamp}.json`), "utf8")) });
/** The stamps of the last 20 reports, newest first; only a missing dir means none, null when it cannot be read. */
const stampsIn = async (dir) => (await readdir(dir).catch((err) => (err.code === "ENOENT" ? [] : null)))?.map((n) => REPORT.exec(n)?.[1]).filter(Boolean).toSorted().toReversed().slice(0, 20);
const reportsDirOf = (projectDir) => join(projectDir, ".karajan", "audit-reports");
/** The latest report of a directory, undefined when there is none; rejects when the directory cannot be read. */
const latestReport = async (dir) => {
  const stamps = await stampsIn(dir);
  if (!stamps) throw new Error("the audit reports could not be read");
  return stamps[0] && readReport(dir, stamps[0]);
};
const knownSlugs = () => getProjects().filter((p) => !p.is_test).map((p) => p.id);
/**
 * HU-5395: GET /api/audit-alerts → [{ slug, at, critical, high }] of the projects whose latest report has critical or
 * high findings; { slug, error: true } when that report or its directory cannot be read, never dropped.
 * @param {{ dirOf?: (slug: string) => string|null, slugs?: () => string[], log?: { warn: (msg: string) => void } }} [deps]
 */
export function createAuditAlertsRouter({ dirOf = projectDirForSlug, slugs = knownSlugs, log = console } = {}) {
  const alertOf = async (slug) => {
    const dir = dirOf(slug);
    if (!dir) return null;
    let latest;
    try { latest = await latestReport(reportsDirOf(dir)); } catch (err) {
      log.warn(`[audit-alerts] ${slug}: ${err.message}`);
      return { slug, error: true };
    }
    const { critical = 0, high = 0 } = latest?.summary ?? {};
    return critical + high > 0 ? { slug, at: latest.at, critical, high } : null;
  };
  return Router().get("/", async (_req, res) => res.json((await Promise.all(slugs().map(alertOf))).filter(Boolean)));
}
/** @param {{ dirOf?: (slug: string) => string|null }} [deps] */
export function createAuditRouter({ dirOf = projectDirForSlug } = {}) {
  const router = Router();
  const withDir = (handler) => async (req, res) => {
    const projectDir = dirOf(req.params.slug);
    if (!projectDir) return res.status(404).json({ ok: false, error: `project "${req.params.slug}" not found` });
    return handler(req, res, reportsDirOf(projectDir));
  };
  router.get("/:slug", withDir(async (req, res, dir) => {
    const stamps = await stampsIn(dir);
    if (!stamps) return res.status(500).json({ ok: false, error: "the audit reports could not be read" });
    const reports = await Promise.all(stamps.map((s) => readReport(dir, s)));
    if (!reports.length) return res.status(404).json({ ok: false, error: "no audit yet: run kj audit in this project" });
    res.json({ ok: true, latest: reports[0], runs: reports.map(({ stamp, at, mode, summary }) => ({ stamp, at, mode, summary })) });
  }));
  router.get("/:slug/:stamp", withDir(async (req, res, dir) => {
    if (!STAMP.test(req.params.stamp)) return res.status(400).json({ ok: false, error: "invalid stamp" });
    const report = await readReport(dir, req.params.stamp).catch((err) => (err.code === "ENOENT" ? null : Promise.reject(err)));
    if (!report) return res.status(404).json({ ok: false, error: `no audit report ${req.params.stamp}` });
    res.json({ ok: true, report });
  }));
  return router;
}
export default createAuditRouter();
