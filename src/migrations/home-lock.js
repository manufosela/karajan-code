/**
 * HU-5581 (HU-5569, Solomon on HU-5570): one migration pass at a time per Karajan home.
 * The lock is an exclusive SQLite transaction on `<home>/migrations.lock.db`, held while the pass
 * runs and rolled back after it: nothing is ever written. The operating system drops it with its
 * owner's process, so a dead owner's lock needs no takeover and no lock file is removed by path.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
// KJC-TSK-0618 (SQL-D): karajan-core's adapter over node:sqlite, built into Node.
import { openDatabase } from "karajan-core/db";

const LOCK_FILE = "migrations.lock.db";
const POLL_MS = 50;
const TIMEOUT_MS = 120_000;
const SQLITE_BUSY = 5;

/** Opens the exclusive transaction on `db`: false while another connection holds it. */
function tryLock(db) {
  try {
    db.exec("BEGIN EXCLUSIVE");
    return true;
  } catch (err) {
    if (err.errcode === SQLITE_BUSY) return false;
    throw err;
  }
}

/** Opens `lock` and polls, without blocking the event loop, until it holds the lock or times out. */
async function acquire(lock, timeoutMs) {
  const db = openDatabase(lock);
  try {
    db.pragma("busy_timeout = 0");
    const deadline = Date.now() + timeoutMs;
    while (!tryLock(db)) {
      if (Date.now() > deadline) throw new Error(`${lock}: another kj holds the migrations lock`);
      await delay(POLL_MS);
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * Run `fn` holding the home's migration lock; waits while another pass holds it.
 * @template T
 * @param {string} home - the Karajan home
 * @param {() => Promise<T>} fn
 * @param {{ timeoutMs?: number }} [options] - how long to wait for the lock (default 2 minutes)
 * @returns {Promise<T>}
 */
export async function withHomeLock(home, fn, { timeoutMs = TIMEOUT_MS } = {}) {
  mkdirSync(home, { recursive: true });
  const db = await acquire(join(home, LOCK_FILE), timeoutMs);
  try {
    return await fn();
  } finally {
    try { db.exec("ROLLBACK"); } finally { db.close(); }
  }
}
