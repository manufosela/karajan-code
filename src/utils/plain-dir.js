// HU-5699, HU-5705: a directory kj keeps under a project, each part a real directory: kj neither writes nor reads through a link.
import fs from "node:fs";
import { join } from "node:path";

/**
 * root joined with parts, each part checked before the next is touched, so a link is never followed.
 * @param {string} root
 * @param {string[]} parts
 * @param {{create?: boolean}} [options] create makes each missing part (kj notebook writes); false creates nothing (a reader)
 * @returns {string|null} the directory, or null when a part is missing and create is false
 * @throws {Error} code ENOTPLAINDIR when a part is a link or a file
 */
export function plainDir(root, parts, { create = true } = {}) {
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    if (create) fs.mkdirSync(dir, { recursive: true });
    const stat = fs.lstatSync(dir, { throwIfNoEntry: create });
    if (!stat) return null;
    if (!stat.isDirectory()) throw Object.assign(new Error(`${dir} is a link or a file, not a directory inside the project`), { code: "ENOTPLAINDIR" });
  }
  return dir;
}
