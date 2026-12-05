// HU-5365 — /api/audit reads the reports kj audit keeps, never leaving .karajan/audit-reports.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { createAuditRouter, createAuditAlertsRouter } from "../src/routes/audit.js";
const fsFault = vi.hoisted(() => ({ readdir: null }));
vi.mock("node:fs/promises", async (orig) => ((real) => ({ ...real, readdir: (...a) => (fsFault.readdir ? Promise.reject(fsFault.readdir) : real.readdir(...a)) }))(await orig()));
let projectDir, app;
const report = (day, critical) => JSON.stringify({ at: `2026-12-0${day}T10:00:00.000Z`, mode: "full", summary: { critical }, findings: [] });
beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), "hu-board-audit-"));
  app = express().use("/api/audit", createAuditRouter({ dirOf: (slug) => (slug === "proj" ? projectDir : null) }));
});
afterEach(() => { fsFault.readdir = null; rmSync(projectDir, { recursive: true, force: true }); });
function seed() {
  const dir = join(projectDir, ".karajan", "audit-reports");
  mkdirSync(dir, { recursive: true });
  for (const day of [1, 2]) writeFileSync(join(dir, `audit-2026-12-0${day}T10-00-00-000Z.json`), report(day, day));
  writeFileSync(join(dir, "audit-2026-12-02T10-00-00-000Z.md"), "# md");
}
describe("GET /api/audit/:slug", () => {
  it("returns the latest report and the runs, newest first", async () => {
    seed();
    const res = await request(app).get("/api/audit/proj");
    expect(res.body.latest).toMatchObject({ stamp: "2026-12-02T10-00-00-000Z", summary: { critical: 2 } });
    expect(res.body.runs.map((r) => r.summary.critical)).toEqual([2, 1]);
    expect(res.body.runs[0]).not.toHaveProperty("findings");
  });
  it("is 404 when the project has no audit, or is unknown", async () => {
    expect((await request(app).get("/api/audit/proj")).status).toBe(404);
    expect((await request(app).get("/api/audit/other")).status).toBe(404);
  });
  it("is 500 without the path when the reports dir cannot be read", async () => {
    fsFault.readdir = Object.assign(new Error(`EACCES: permission denied, scandir '${projectDir}'`), { code: "EACCES" });
    const res = await request(app).get("/api/audit/proj"); expect([res.status, res.body]).toEqual([500, { ok: false, error: "the audit reports could not be read" }]);
  });
});
describe("GET /api/audit/:slug/:stamp", () => {
  it("returns the report of that stamp, 404 when there is none", async () => {
    seed();
    expect((await request(app).get("/api/audit/proj/2026-12-01T10-00-00-000Z")).body.report.summary.critical).toBe(1);
    expect((await request(app).get("/api/audit/proj/2020-01-01")).status).toBe(404);
  });
  it("rejects a stamp that tries to leave the reports dir", async () => {
    seed();
    for (const stamp of ["..%2F..%2Fsecret", "..", "a.b"]) expect((await request(app).get(`/api/audit/proj/${stamp}`)).status).toBe(400);
  });
});
describe("GET /api/audit-alerts (HU-5395)", () => {
  it("lists only the known projects whose latest report has critical or high findings", async () => {
    seed();
    const alerts = express().use("/api/audit-alerts", createAuditAlertsRouter({ dirOf: (s) => (s === "proj" ? projectDir : null), slugs: () => ["proj", "other"] }));
    expect((await request(alerts).get("/api/audit-alerts")).body).toEqual([{ slug: "proj", at: "2026-12-02T10:00:00.000Z", critical: 2, high: 0 }]);
  });
  it("a project without audit reports has no alert", async () => {
    const alerts = express().use("/", createAuditAlertsRouter({ dirOf: () => projectDir, slugs: () => ["proj"] }));
    expect((await request(alerts).get("/")).body).toEqual([]);
  });
  it("reads only the latest report: a bad old one is ignored, a bad latest one is flagged", async () => {
    seed(); const dir = join(projectDir, ".karajan", "audit-reports"), log = { warn: vi.fn() };
    writeFileSync(join(dir, "audit-2026-11-30T10-00-00-000Z.json"), "{bad"); // an old bad report
    const alerts = () => request(express().use("/", createAuditAlertsRouter({ dirOf: () => projectDir, slugs: () => ["proj"], log }))).get("/");
    expect((await alerts()).body).toEqual([{ slug: "proj", at: "2026-12-02T10:00:00.000Z", critical: 2, high: 0 }]);
    writeFileSync(join(dir, "audit-2026-12-03T10-00-00-000Z.json"), "{bad");
    expect((await alerts()).body).toEqual([{ slug: "proj", error: true }]);
    fsFault.readdir = Object.assign(new Error("EACCES"), { code: "EACCES" }); rmSync(join(dir, "audit-2026-12-03T10-00-00-000Z.json")); // an unreadable dir is flagged too
    expect((await alerts()).body).toEqual([{ slug: "proj", error: true }]);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });
});
