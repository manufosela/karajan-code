import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import setup from "../global-setup.js";

const KEYS = ["TMPDIR", "TMP", "TEMP"];
const DAY_MS = 24 * 60 * 60 * 1000;

describe("global-setup run temp dir (HU-5810)", () => {
  let scratch;
  let saved;
  let teardown;

  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    scratch = fs.mkdtempSync(path.join(saved.TMPDIR || "/tmp", "hu5810-scratch-"));
    process.env.TMPDIR = scratch;
    delete process.env.TMP;
    delete process.env.TEMP;
    teardown = undefined;
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("points os.tmpdir() at a fresh run dir inside the previous temp dir", () => {
    teardown = setup();
    const dir = os.tmpdir();
    expect(path.dirname(dir)).toBe(scratch);
    expect(path.basename(dir)).toMatch(/^karajan-vitest-run-/);
    expect(process.env.TMP).toBe(dir);
    expect(process.env.TEMP).toBe(dir);
    teardown();
  });

  it("teardown removes the run dir and restores the env, including unset keys", () => {
    teardown = setup();
    const dir = os.tmpdir();
    const leaked = fs.mkdtempSync(path.join(dir, "kj-gh-"));
    expect(fs.existsSync(leaked)).toBe(true);
    teardown();
    expect(fs.existsSync(leaked)).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
    expect(process.env.TMPDIR).toBe(scratch);
    expect("TMP" in process.env).toBe(false);
    expect("TEMP" in process.env).toBe(false);
  });

  it("still sweeps stale karajan-vitest-* dirs of the original temp dir", () => {
    const stale = path.join(scratch, "karajan-vitest-stale");
    const fresh = path.join(scratch, "karajan-vitest-fresh");
    fs.mkdirSync(stale);
    fs.mkdirSync(fresh);
    const old = new Date(Date.now() - 2 * DAY_MS);
    fs.utimesSync(stale, old, old);
    teardown = setup();
    teardown();
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});
