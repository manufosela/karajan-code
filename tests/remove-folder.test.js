import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { removeFolder } from "./_helpers/remove-folder.js";
import { makeScenarioProject } from "./scenarios/helpers/scenario-project.js";

describe("removeFolder", () => {
  it("cleans up a scenario project while a child writes in its kj home", async () => {
    const project = makeScenarioProject();
    const script = `
      const fs = require('node:fs'), path = require('node:path');
      const dir = process.argv[1], end = Date.now() + 1000;
      let i = 0;
      function write() {
        try {
          fs.writeFileSync(path.join(dir, 'file-' + i++), 'MARKER_CONTENT');
          if (i === 1) process.stdout.write('ready\\n');
          if (Date.now() < end) setTimeout(write, 1);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      write();
    `;
    const child = spawn(process.execPath, ["-e", script, project.kjHome], { stdio: ["ignore", "pipe", "pipe"] });
    const exited = once(child, "exit");
    try {
      await once(child.stdout, "data");
      project.cleanup();
      expect(fs.existsSync(project.root)).toBe(false);
      const [code] = await exited;
      expect(code).toBe(0);
      expect(fs.existsSync(project.root)).toBe(false);
    } finally {
      child.kill();
      fs.rmSync(project.root, { recursive: true, force: true });
    }
  }, 10_000);

  it("removes a folder while a child creates files and nested folders", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kj-remove-folder-"));
    const script = `
      const fs = require('node:fs'), path = require('node:path');
      const dir = process.argv[1], end = Date.now() + 2000;
      let i = 0;
      function write() {
        try {
          const nested = path.join(dir, 'nested-' + i++);
          fs.mkdirSync(nested);
          fs.writeFileSync(path.join(nested, 'file'), 'MARKER_CONTENT');
          if (i === 1) process.stdout.write('ready\\n');
          if (Date.now() < end) setTimeout(write, 1);
        } catch { process.exit(0); }
      }
      write();
    `;
    const child = spawn(process.execPath, ["-e", script, dir], { stdio: ["ignore", "pipe", "pipe"] });
    const exited = once(child, "exit");
    try {
      await once(child.stdout, "data");
      removeFolder(dir);
      expect(fs.existsSync(dir)).toBe(false);
      const [code] = await exited;
      expect(code).toBe(0);
      expect(fs.existsSync(dir)).toBe(false);
    } finally {
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 10_000);

  it.each(["ENOTEMPTY", "EBUSY", "EPERM"])("restarts removal after %s with a delay", (code) => {
    const error = Object.assign(new Error(code), { code });
    const times = [];
    const rm = vi.fn(() => {
      times.push(Date.now());
      if (times.length === 1) throw error;
    });
    const warn = vi.fn();
    removeFolder("MARKER_FOLDER", { timeoutMs: 1000, delayMs: 20, rm, warn });
    expect(rm).toHaveBeenCalledTimes(2);
    expect(rm).toHaveBeenNthCalledWith(1, "MARKER_FOLDER", { recursive: true, force: true });
    expect(rm).toHaveBeenNthCalledWith(2, "MARKER_FOLDER", { recursive: true, force: true });
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(15);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["EACCES", "ENOTDIR"])("throws %s immediately without retrying", (code) => {
    const error = Object.assign(new Error(code), { code });
    const rm = vi.fn(() => { throw error; });
    const warn = vi.fn();
    expect(() => removeFolder("MARKER_FOLDER", { timeoutMs: 1000, delayMs: 20, rm, warn })).toThrow(error);
    expect(rm).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns with the folder path and returns when retries time out", () => {
    const rm = vi.fn(() => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); });
    const warn = vi.fn();
    expect(() => removeFolder("MARKER_FOLDER", { timeoutMs: 40, delayMs: 10, rm, warn })).not.toThrow();
    expect(rm.mock.calls.length).toBeGreaterThan(1);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls.flat().join(" ")).toContain("MARKER_FOLDER");
  });
});
