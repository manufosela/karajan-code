// HU-5699, HU-5705, HU-5709: a directory kj keeps under a project, each part a real directory: kj neither writes nor reads through a link.
// HU-5708: and a card's lock in it, one implementation for kj notebook and kj review's proposals.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { dirname, join, resolve } from "node:path";

const notPlain = (dir) => Object.assign(new Error(`${dir} is a link or a file, not a directory inside the project`), { code: "ENOTPLAINDIR" });

/**
 * Runs fn from inside root/parts, entering one part at a time by its bare name: each is checked as a real directory
 * before it is entered and again once inside (a swap in between lands elsewhere, and is caught), so fn can work on
 * files by bare name and never through a link. The directory kj was in is restored always.
 * @param {string} root
 * @param {string[]} parts
 * @param {() => any} fn synchronous
 * @param {{create?: boolean}} [options] create makes each missing part (kj notebook writes); false creates nothing (a reader)
 * @returns {any} what fn returns, or null when a part is missing and create is false
 * @throws {Error} code ENOTPLAINDIR when a part is a link or a file, or was swapped for one
 */
export function inPlainDir(root, parts, fn, { create = true } = {}) {
  const origin = process.cwd();
  try {
    let shown = resolve(root);
    process.chdir(shown);
    for (const part of parts) {
      shown = join(shown, part);
      if (!enterPart(part, shown, create)) return null;
    }
    return fn();
  } finally {
    process.chdir(origin);
  }
}

function enterPart(part, shown, create) {
  if (create) fs.mkdirSync(part, { recursive: true });
  const before = fs.lstatSync(part, { throwIfNoEntry: create });
  if (!before) return false;
  if (!before.isDirectory()) throw notPlain(shown);
  process.chdir(part);
  const inside = fs.statSync(".");
  if (inside.ino !== before.ino || inside.dev !== before.dev) throw notPlain(shown);
  return true;
}

/** name, opened by bare name in the directory kj is in, never through a link (O_NOFOLLOW) nor waiting on a FIFO (O_NONBLOCK): its descriptor only when fstat says it is a regular file. */
export function openPlainFile(name, flags) {
  const fd = fs.openSync(name, flags | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let plain = false;
  try { plain = fs.fstatSync(fd).isFile(); } finally { if (!plain) fs.closeSync(fd); }
  if (plain) return fd;
  throw Object.assign(new Error(`${name} is not a plain file: kj neither reads nor writes a FIFO or a device`), { code: "ENOTPLAINFILE" });
}

/** HU-6277: the text of name, read by bare name in the directory kj is in through openPlainFile (ELOOP for a link, ENOTPLAINFILE for a FIFO). */
export function readPlainFile(name) {
  const fd = openPlainFile(name, fs.constants.O_RDONLY);
  try { return fs.readFileSync(fd, "utf8"); } finally { fs.closeSync(fd); }
}

/** What is at file, a link never followed: undefined when nothing is, also when one of its directories is now a file (ENOTDIR). Any other error throws. */
export function lstatOf(file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (err) {
    if (err.code === "ENOTDIR") return undefined;
    throw err;
  }
}

/**
 * The card's lock, created exclusively by bare name in the directory kj is in (one already there, or a link, stops this run); its descriptor
 * stays open until the card is freed and gives the identity that later proves the lock is this run's.
 * @param {string} name the lock's bare name
 * @param {string} shown its path, for messages
 * @returns {{name: string, shown: string, fd: number, dev: bigint, ino: bigint, dirDev: bigint, dirIno: bigint}}
 * @throws {Error} code ECARDHELD, with lock (shown), when another run holds the card
 */
export function holdCard(name, shown) {
  let fd;
  try {
    fd = fs.openSync(name, "wx");
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    throw Object.assign(new Error(`another kj notebook run holds the card (lock ${shown}): wait for it to end, or delete the lock if none is running`, { cause: err }), { code: "ECARDHELD", lock: shown });
  }
  const lock = { name, shown, fd, dev: null, ino: null, dirDev: null, dirIno: null };
  try {
    const { dev, ino } = fs.fstatSync(fd, { bigint: true }); // the file this descriptor created: never a later lookup of its name
    const { dev: dirDev, ino: dirIno } = fs.statSync(".", { bigint: true }); // the directory kj is in, where that file was created by bare name
    Object.assign(lock, { dev, ino, dirDev, dirIno });
    fs.writeSync(fd, `${process.pid}\n`);
    return lock;
  } catch (err) {
    throw errorAfterFreeing(lock, err);
  }
}

/** Frees the card from the directory kj is in, still the one holdCard ran in: null once this run's own lock is removed, else why it was left; its descriptor closed either way. */
export function freeLock(lock) {
  try {
    dropOwnLock(lock);
    return null;
  } catch (err) {
    return err.message;
  } finally {
    fs.closeSync(lock.fd);
  }
}

/** err, once this run's lock is freed from the directory kj is in (freeLock); with why the lock was left, when it was. */
export function errorAfterFreeing(lock, err) {
  const left = freeLock(lock);
  return left === null ? err : new Error(`${err.message}; ${left}`, { cause: err });
}

/** Frees the card from inside the re-entered checked directories root/parts: null once this run's own lock is removed, else why nothing was. */
export function freeCard(root, parts, lock) {
  try {
    return inPlainDir(root, parts, () => dropOwnLock(lock), { create: false }) ? null : lockGone(lock);
  } catch (err) {
    return err.message;
  } finally {
    fs.closeSync(lock.fd); // only now: while it is open, no new file can be given the identity the lock is checked by
  }
}

/**
 * Removes this run's lock by bare name from the directory kj is in. Nothing is renamed unless that directory is the one the lock was
 * created in and the name still holds the file this run created; then renamed to a name only this run uses, it is removed there when
 * it is still that file, else put back (a swap in the instant between the check and the rename). Throws why it was left.
 */
function dropOwnLock(lock) {
  const { name, shown } = lock;
  assertLockIsOwn(lock);
  const suffix = `.${process.pid}.${randomUUID()}.free`;
  const held = `${name}${suffix}`;
  try {
    fs.renameSync(name, held);
  } catch (err) {
    throw err.code === "ENOENT" ? new Error(lockGone({ shown }), { cause: err }) : err;
  }
  if (sameFile(fs.lstatSync(held, { bigint: true }), lock)) {
    fs.unlinkSync(held);
    return true;
  }
  putBack(name, suffix, shown);
  throw lockReplaced(shown);
}

/** Before anything is renamed: kj is in the directory the lock was created in and the name still holds this run's lock. Throws, touching no file, when either was replaced. */
function assertLockIsOwn({ name, shown, dev, ino, dirDev, dirIno }) {
  if (dev === null) throw new Error(`kj could not read which file ${shown} is or which directory holds it: it left the lock untouched`);
  if (!sameFile(fs.statSync(".", { bigint: true }), { dev: dirDev, ino: dirIno })) {
    throw new Error(`${dirname(shown)} is not the directory this run's lock was created in (it was replaced while kj worked): kj left ${shown} untouched`);
  }
  const now = fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
  if (!now) throw new Error(lockGone({ shown }));
  if (!sameFile(now, { dev, ino })) throw lockReplaced(shown);
}

const sameFile = (stat, { dev, ino }) => stat.dev === dev && stat.ino === ino;
const lockReplaced = (shown) => new Error(`${shown} is not the lock this run created (it was replaced while kj worked): kj left it untouched`);

/** Another run's lock, back under its name by a new link, which fails rather than replace a lock created meanwhile; only then is the held name removed. */
function putBack(name, suffix, shown) {
  try {
    fs.linkSync(`${name}${suffix}`, name);
  } catch (err) {
    throw new Error(`${shown} was replaced while kj worked and kj could not put the replacement back: it is left as ${shown}${suffix}`, { cause: err });
  }
  fs.unlinkSync(`${name}${suffix}`);
}

const lockGone = ({ shown }) => `${shown} is gone (moved or removed while kj worked): kj removed nothing`;
