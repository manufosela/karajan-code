// HU-5365 — the latest kj audit of a project, read-only from <projectDir>/.karajan/audit-reports (404 for an unknown slug). GET /api/audit/:slug → { latest, runs } ; GET /api/audit/:slug/:stamp → that report.
import { Router } from "express";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { projectDirForSlug } from "../project-dir.js";
const STAMP = /^[0-9A-Za-z-]+$/, REPORT = /^audit-([0-9A-Za-z-]+)\.json$/;
const readReport = async (dir, stamp) => ({ stamp, ...JSON.parse(await readFile(join(dir, `audit-${stamp}.json`), "utf8")) });
/** The stamps of the last 20 reports, newest first; only a missing dir means none, null when it cannot be read. */
const stampsIn = async (dir) => (await readdir(dir).catch((err) => (err.code === "ENOENT" ? [] : null)))?.map((n) => REPORT.exec(n)?.[1]).filter(Boolean).toSorted().toReversed().slice(0, 20);
/** @param {{ dirOf?: (slug: string) => string|null }} [deps] */
export function createAuditRouter({ dirOf = projectDirForSlug } = {}) {
  const router = Router();
  const withDir = (handler) => async (req, res) => {
    const projectDir = dirOf(req.params.slug);
    if (!projectDir) return res.status(404).json({ ok: false, error: `project "${req.params.slug}" not found` });
    return handler(req, res, join(projectDir, ".karajan", "audit-reports"));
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
