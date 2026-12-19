// HU-5861: route ids that reach filesystem paths must be one plain path segment.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import request from "supertest";

import { isPlainId, isInside } from "../src/plans-service.js";

let tmp;
let app;
let dbMod;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), "hu-board-ids-"));
  process.env.KJ_HOME = tmp;
  dbMod = await import("../src/db.js");
  dbMod.initDb();
  const { default: apiRoutes } = await import("../src/routes/api.js");
  const { default: pipelineRoutes } = await import("../src/routes/pipeline.js");
  app = express();
  app.use(express.json());
  app.use("/api/pipeline", pipelineRoutes);
  app.use("/api", apiRoutes);
});

afterEach(() => {
  dbMod.closeDb();
  rmSync(tmp, { recursive: true, force: true });
  delete process.env.KJ_HOME;
});

describe("isPlainId / isInside", () => {
  it("accepts one plain segment and rejects everything else", () => {
    for (const ok of ["abc", "a.b", "..x", "prompt-1"]) expect(isPlainId(ok)).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "a\0b", "../x", undefined, 4]) {
      expect(isPlainId(bad)).toBe(false);
    }
  });

  it("tells inside from outside a root", () => {
    expect(isInside("/r", "/r/a")).toBe(true);
    expect(isInside("/r", "/r/..a")).toBe(true);
    expect(isInside("/r", "/r/../a")).toBe(false);
    expect(isInside("/r", "/x")).toBe(false);
  });
});

describe("ids that are not plain are answered 400", () => {
  it("GET /api/runs/:commandId/log does not read outside the runs dir", async () => {
    mkdirSync(join(tmp, "hu-board-runs"));
    writeFileSync(join(tmp, "outside.log"), "secret");
    const res = await request(app).get("/api/runs/..%2Foutside/log");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid id" });
  });

  it("DELETE /api/prompts/:promptId keeps a file one level up", async () => {
    mkdirSync(join(tmp, "prompts"));
    writeFileSync(join(tmp, "victim.json"), "{}");
    const res = await request(app).delete("/api/prompts/..%2Fvictim");
    expect(res.status).toBe(400);
    expect(existsSync(join(tmp, "victim.json"))).toBe(true);
  });

  it("POST /api/prompts/:promptId/answer writes nothing outside", async () => {
    mkdirSync(join(tmp, "prompts"));
    writeFileSync(join(tmp, "victim.json"), "{}");
    const res = await request(app).post("/api/prompts/..%2Fvictim/answer").send({ answer: "x" });
    expect(res.status).toBe(400);
    expect(existsSync(join(tmp, "victim.answer.json"))).toBe(false);
  });

  it("DELETE /api/plans/:planId keeps the file", async () => {
    mkdirSync(join(tmp, "plans", "proj"), { recursive: true });
    writeFileSync(join(tmp, "victim.json"), "{}");
    const res = await request(app).delete("/api/plans/..%2F..%2Fvictim");
    expect(res.status).toBe(400);
    expect(existsSync(join(tmp, "victim.json"))).toBe(true);
  });

  it("GET /api/pipeline/sessions/:id answers 400", async () => {
    const res = await request(app).get("/api/pipeline/sessions/..%2Fx");
    expect(res.status).toBe(400);
  });

  it("DELETE /api/sessions/:id answers 400", async () => {
    const res = await request(app).delete("/api/sessions/..%2Fx");
    expect(res.status).toBe(400);
  });
});

describe("plain ids keep working", () => {
  it("reads a run log by its plain id", async () => {
    mkdirSync(join(tmp, "hu-board-runs"));
    writeFileSync(join(tmp, "hu-board-runs", "cmd-1.log"), "hello");
    const res = await request(app).get("/api/runs/cmd-1/log");
    expect(res.status).toBe(200);
    expect(res.body.content).toBe("hello");
  });

  it("deletes a prompt by its plain id", async () => {
    mkdirSync(join(tmp, "prompts"));
    writeFileSync(join(tmp, "prompts", "p-1.json"), "{}");
    const res = await request(app).delete("/api/prompts/p-1");
    expect(res.status).toBe(200);
    expect(existsSync(join(tmp, "prompts", "p-1.json"))).toBe(false);
  });
});
