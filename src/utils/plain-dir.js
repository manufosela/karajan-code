// HU-5699, HU-5705, HU-5709: a directory kj keeps under a project, each part a real directory: kj neither writes nor reads through a link.
import fs from "node:fs";
import { join, resolve } from "node:path";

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
