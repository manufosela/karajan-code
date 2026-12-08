// HU-5581: the home's migrations lock runs one pass at a time, and the OS drops it when its owner dies.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withHomeLock } from "../../src/migrations/home-lock.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LOCK_MODULE = JSON.stringify(new URL("../../src/migrations/home-lock.js", import.meta.url).href);
// A pass in a process of its own, started at `startAt`: it fails if it ever finds another pass inside.
const PASS = `import { rmSync, writeFileSync } from "node:fs";
import { withHomeLock } from ${LOCK_MODULE};
const [home, startAt] = process.argv.slice(1);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
await sleep(Number(startAt) - Date.now());
const inside = home + "/inside";
await withHomeLock(home, async () => { writeFileSync(inside, "", { flag: "wx" }); await sleep(100); rmSync(inside); });`;
// A process of its own that takes the lock, says so and holds it until it is killed.
const HOLD = `import { withHomeLock } from ${LOCK_MODULE};
await withHomeLock(process.argv[1], () => { process.stdout.write("held"); return new Promise((resolve) => setTimeout(resolve, 60_000)); });`;

let home;
let holder;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "kj-home-lock-")); });
afterEach(() => { holder?.kill("SIGKILL"); holder = undefined; rmSync(home, { recursive: true, force: true }); });

/** Starts HOLD; resolves once that process holds the lock. */
const holdInAnotherProcess = () => new Promise((resolve, reject) => {
  holder = spawn(process.execPath, ["--input-type=module", "-e", HOLD, home], { stdio: ["ignore", "pipe", "inherit"] });
  holder.stdout.once("data", resolve);
  holder.once("exit", (code) => reject(new Error(`the holder exited (${code}) before holding the lock`)));
});
const lockedMessage = () => `${join(home, "migrations.lock.db")}: another kj holds the migrations lock`;

describe("withHomeLock (HU-5581)", () => {
  it("releases the lock when the pass throws", async () => {
    await expect(withHomeLock(home, async () => { throw new Error("MARKER_BOOM"); })).rejects.toThrow("MARKER_BOOM");
    expect(await withHomeLock(home, async () => "MARKER_RAN", { timeoutMs: 200 })).toBe("MARKER_RAN");
  });

  it("makes a second caller wait until the first releases the lock", async () => {
    const order = [];
    const held = Promise.withResolvers();
    const first = withHomeLock(home, () => held.promise);
    const second = withHomeLock(home, async () => order.push("second ran"));
    await sleep(200);
    held.resolve();
    await first;
    order.push("first released");
    await second;
    expect(order).toEqual(["first released", "second ran"]);
  });

  it("gives up with a fixed message, without running the pass, once the timeout passes", async () => {
    await holdInAnotherProcess();
    let ran = false;
    const started = Date.now();
    await expect(withHomeLock(home, async () => { ran = true; }, { timeoutMs: 200 })).rejects.toThrow(lockedMessage());
    expect([ran, Date.now() - started >= 200]).toEqual([false, true]);
  }, 10_000);

  it("takes over the lock of a process killed while holding it, runs the pass and releases the lock", async () => {
    await holdInAnotherProcess();
    await expect(withHomeLock(home, async () => "MARKER_EARLY", { timeoutMs: 100 })).rejects.toThrow(lockedMessage());
    const killed = new Promise((resolve) => holder.once("exit", resolve));
    holder.kill("SIGKILL");
    await killed;
    expect(await withHomeLock(home, async () => "MARKER_RAN", { timeoutMs: 2_000 })).toBe("MARKER_RAN");
    expect(await withHomeLock(home, async () => "MARKER_AGAIN", { timeoutMs: 200 })).toBe("MARKER_AGAIN");
  }, 10_000);

  it("runs the passes of processes contending for the lock one at a time", async () => {
    const startAt = String(Date.now() + 500);
    const exits = Array.from({ length: 6 }, () => new Promise((resolve) => {
      spawn(process.execPath, ["--input-type=module", "-e", PASS, home, startAt], { stdio: "inherit" }).on("exit", resolve);
    }));
    expect(await Promise.all(exits)).toEqual(new Array(6).fill(0));
  }, 30_000);
});
