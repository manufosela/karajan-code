// HU-6122: a kj test or kj test --retry that records nothing leaves the tree as it found it. stateOf photographs the tree just
// before the tester runs; on a refusal, or a throw, each path changed since is copied, as the tester left it, under
// .karajan/harness/refused-tests/<card id>/, then put back, never through a link. A tester that moved HEAD or changed the
// index is left alone: undoing a commit or a staged change is not kj's call.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { treeChanges } from "../usage/tree-lines.js";
import { insideProject } from "./contract.js";

/** HU-6264: the one extension of a copy kj keeps, so that no test runner collects it. */
export const REFUSED_EXT = ".refused";
const REFUSED_ROOT = ".karajan/harness/refused-tests";
const git = (dir, args, env = process.env) => execFileSync("git", args, { cwd: dir, env, maxBuffer: Infinity, stdio: "pipe" }); // a git that fails throws
function lstatOf(file) { // the entry at file, a link never followed; no entry either when one of its directories is now a file (ENOTDIR)
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false });
  } catch (err) {
    if (err.code === "ENOTDIR") {
      return undefined;
    }
    throw err;
  }
}
function throughLink(root, rel) { // whether a directory on the way from root to rel is a link or a file: kj never reads, writes nor deletes through one
  const dirs = rel.split("/").slice(0, -1);
  return dirs.some((_, i) => {
    const st = lstatOf(join(root, ...dirs.slice(0, i + 1)));
    return st !== undefined && !st.isDirectory();
  });
}
// what a path behind a link reads as: nothing to copy nor to put back (falsy, as null is), yet never equal to a real entry, so a path that went behind a link, or came out from behind one, counts as changed
const BEHIND_LINK = false;
function onDisk(root, rel) { // rel as it is under root, never read through a link: a link's target, a file's bytes and mode, a directory, null when there is none, BEHIND_LINK when a directory on its way is a link or a file
  if (throughLink(root, rel)) return BEHIND_LINK;
  const file = join(root, rel);
  const st = lstatOf(file);
  if (!st) return null;
  if (st.isSymbolicLink()) return { link: fs.readlinkSync(file) };
  return st.isFile() ? { data: fs.readFileSync(file), mode: st.mode & 0o7777 } : { dir: true };
}
/** HU-6423: rel's text when it is a regular file inside root, never read through a link; null for anything else. */
export const textOnDisk = (root, rel) => (insideProject(rel) ? onDisk(root, rel)?.data?.toString("utf8") : null) ?? null;
// HEAD's commit and branch, and the index by what it stages (each path's mode, object and stage, the whole repository's), never
// by its bytes: kj's own git diff refreshes their stat data, and a refused run's index is read after kj's red check (HU-6122)
const headAndIndex = (dir) => ({ head: git(dir, ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]).toString().trim(), index: git(dir, ["ls-files", "--stage", "-z", "--", ":/"]).toString() });
/** HU-5672: the tree as an attempt finds it: each path that differs from base as it is on disk, then HEAD and the index. */
export function stateOf(dir, base) {
  const files = new Map(treeChanges(dir, base).map((c) => [c.path, onDisk(dir, c.path)]));
  return { files, ...headAndIndex(dir) };
}
const movedFrom = (dir, before) => { const { head, index } = headAndIndex(dir); return [...(head === before.head ? [] : ["HEAD"]), ...(index === before.index ? [] : ["the index"])]; };
const pathsFrom = (dir, base, before) => [...new Set(before.files.keys()).union(new Set(treeChanges(dir, base).map((c) => c.path)))].filter((p) => !isDeepStrictEqual(onDisk(dir, p), before.files.get(p))).toSorted();
/** HU-5672: what an attempt changed: HEAD, the index, and each path that differs from base, before or after it, not on disk as it was (type, bytes, mode or link target). */
export const changedFrom = (dir, base, before) => [...movedFrom(dir, before), ...pathsFrom(dir, base, before)];

/** HU-6122: after a run that recorded nothing, the tree as `found` ({ base, ...stateOf }) had it, said in one warning naming the copy of what the tester left; a failure here is warned, never thrown over the refusal's own error. */
export function putBackRefused({ projectDir, found, cardId, logger, who = "the tester" }) { // HU-6134: the coder's refused skeleton too
  try {
    const moved = movedFrom(projectDir, found);
    if (moved.length) return logger.warn(`${cardId}: kj puts nothing back, as ${who} changed ${moved.join(" and ")}: the tree stays as ${who} left it.`);
    const changed = pathsFrom(projectDir, found.base, found);
    if (!changed.length) return;
    const folder = `.karajan/harness/refused-tests/${cardId}`;
    const { left, kept } = putBack(projectDir, found, changed, folder);
    const copies = kept.filter((p) => lstatOf(join(projectDir, `${folder}/${p}${REFUSED_EXT}`))).map((p) => `${p}${REFUSED_EXT}`); // only those a copy was written for
    const named = copies.length ? `, each file with the ${REFUSED_EXT} extension: ${copies.join(", ")}` : "";
    const why = left.length ? `; left as ${who} left them, as kj cannot put them back safely: ${left.join(", ")}` : "";
    logger.warn(`${cardId}: kj recorded nothing, so it put the tree back as the run found it; what ${who} left is kept in ${folder}${named}${why}.`);
  } catch (err) {
    logger.warn(`${cardId}: kj could not put the tree back after the refusal: ${err.message}`);
  }
}
/** HU-6236: what kj hu move --already-met reads and checks before the board takes the close, so that what can fail there fails first: the
 * card's folder, as putBack checks it, and each path as HEAD has it (null: none). Its `run`, once the board closed the card, keeps each path
 * under the folder (an earlier copy goes, as a refused run's does) and puts it as HEAD has it, or takes it away; each retired path, where the
 * tester left nothing, it puts as HEAD has it. It returns what putBack does, with the retired paths put back (back). */
export function prepareTakeAway(dir, cardId, paths, retired = []) {
  const folder = checkedFolder(dir, `.karajan/harness/refused-tests/${cardId}`);
  const found = { base: "HEAD", files: new Map([...paths, ...retired].map((p) => [p, fromBase(dir, "HEAD", p)])) };
  const run = () => {
    const { taken, left } = paths.length ? putBack(dir, found, paths, folder) : { taken: [], left: [] };
    return { taken, back: retired.filter((p) => tried(left, p, () => putRetiredBack(dir, p, found.files.get(p)))), left };
  };
  return { folder, run };
}
function putRetiredBack(dir, p, target) { // a test the tester deleted, as HEAD has it: never through a link, never over an entry that came there since (create's EEXIST)
  if (throughLink(dir, p)) return false;
  if (target) {
    fs.mkdirSync(dirname(join(dir, p)), { recursive: true });
    create(join(dir, p), target);
  }
  return true;
}
function checkedFolder(dir, folder) { // the folder is removed whole: never one a card id could take out of kj's state, nor one behind a link
  if (!/^\.karajan\/harness\/refused-tests\/[\w-]+$/.test(folder)) throw new Error(`not a card id kj can name a folder after: ${folder}`);
  if (throughLink(dir, folder)) throw new Error(`${folder} is behind a link, so kj keeps no copy and puts nothing back`);
  return folder;
}
function putBack(dir, found, paths, folder) { // every copy first, then each path as found had it, else as base has it, else gone; returns the paths put back (taken) and those left, with why
  fs.rmSync(join(dir, checkedFolder(dir, folder)), { recursive: true, force: true }); // the previous refused run's copy goes, a link in it never followed
  fs.mkdirSync(join(dir, folder), { recursive: true });
  const left = [];
  const kept = paths.filter((p) => tried(left, p, () => keep(dir, p, folder))); // a path whose copy failed is never put back
  const back = (p) => restore(dir, p, found.files.has(p) ? found.files.get(p) : fromBase(dir, found.base, p));
  const again = kept.filter((p) => !tried([], p, () => back(p))); // a folder in a path's way holds only empty folders once the paths in it are put back
  const failed = new Set(again.filter((p) => !tried(left, p, () => back(p))));
  return { taken: kept.filter((p) => !failed.has(p)), kept, left };
}
function tried(left, path, step) { // true when step did it; else the path is left, named with why
  try {
    if (step()) return true;
    left.push(`${path} (behind a link)`);
  } catch (err) {
    left.push(`${path} (${err.code ?? err.message})`);
  }
  return false;
}
function keep(dir, p, folder) { // what the tester left at p, under folder: a file with its mode, a link as a link; a directory's files are paths of their own
  const left = onDisk(dir, p); // behind a link the tester made: nothing of the project's to copy; the link is a path of its own
  if (!left || left.dir) return true;
  const copy = `${folder}/${p}${REFUSED_EXT}`;
  if (throughLink(dir, copy)) return false;
  fs.mkdirSync(dirname(join(dir, copy)), { recursive: true });
  create(join(dir, copy), left);
  return true;
}
export { keep as keepRefused }; // HU-6236: kj hu move --already-met keeps the tester's files the same way
function oldCopies(dir, rel, out = []) { // the entries under rel without the extension, a link never followed
  for (const entry of fs.readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = `${rel}/${entry.name}`;
    if (entry.isDirectory()) oldCopies(dir, path, out);
    else if (!entry.name.endsWith(REFUSED_EXT)) out.push(path);
  }
  return out;
}
/** HU-6264: renames the copies an older kj left under refused-tests without the extension; never through a link, a name taken stays and is said, once how many were renamed. */
export function renameOldRefused(projectDir, logger) {
  try {
    if (throughLink(projectDir, `${REFUSED_ROOT}/.`) || !lstatOf(join(projectDir, REFUSED_ROOT))?.isDirectory()) return; // throughLink checks every directory up to the last segment, so the root itself counts
    let renamed = 0;
    for (const old of oldCopies(projectDir, REFUSED_ROOT)) {
      const next = `${old}${REFUSED_EXT}`;
      if (lstatOf(join(projectDir, next))) logger.warn(`${old} stays as it is: ${next} already exists`);
      else { fs.renameSync(join(projectDir, old), join(projectDir, next)); renamed += 1; }
    }
    if (renamed) logger.warn(`kj renamed ${renamed} copies under ${REFUSED_ROOT} to end in ${REFUSED_EXT}, so no test runner collects them.`);
  } catch (err) {
    logger.warn(`kj could not rename the copies under ${REFUSED_ROOT}: ${err.message}`);
  }
}
function restore(dir, p, target) { // p as target has it, never through a link: what is there goes (a directory only when it holds nothing but empty directories), then target comes; a target behind a link is none, its link a path of its own
  const now = onDisk(dir, p);
  if (now === BEHIND_LINK) return false;
  if (isDeepStrictEqual(now, target)) return true;
  const file = join(dir, p);
  const st = lstatOf(file);
  if (st?.isDirectory()) rmEmptyDirs(file);
  else if (st) fs.unlinkSync(file);
  if (!target) return true;
  fs.mkdirSync(dirname(file), { recursive: true });
  create(file, target);
  return true;
}
function rmEmptyDirs(dir) { // the empty directories below dir, deepest first, then dir: rmdir takes only an empty one, so a file in them (one git ignores, never copied) stays and dir with it (ENOTEMPTY); a link in them is an entry, never followed
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) rmEmptyDirs(join(dir, entry.name));
  }
  fs.rmdirSync(dir);
}
function create(file, entry) { // a new entry where there is none: a link, a directory, or a file opened exclusively (never through a link) with its exact mode or, from base, git checkout's under the umask
  if (entry.link !== undefined) return fs.symlinkSync(entry.link, file);
  if (entry.dir) return fs.mkdirSync(file);
  const fd = fs.openSync(file, "wx", entry.mode);
  try {
    fs.writeFileSync(fd, entry.data);
    if (!entry.checkout) fs.fchmodSync(fd, entry.mode);
  } finally {
    fs.closeSync(fd);
  }
}
function fromBase(dir, base, p) { // p as base has it, or null when base has none: a link, a directory (a tree or a submodule), or a file as git checkout writes it (its filters applied, its mode under the umask)
  const entry = git(dir, ["ls-tree", "-z", base, "--", p], { ...process.env, GIT_LITERAL_PATHSPECS: "1" }).toString().split("\0")[0]; // the path relative to dir, never a pattern
  if (!entry) return null;
  const [mode, type, object] = entry.slice(0, entry.indexOf("\t")).split(" ");
  if (type !== "blob") return { dir: true };
  if (mode === "120000") return { link: git(dir, ["cat-file", "blob", object]).toString() };
  return { data: git(dir, ["cat-file", "--filters", `${base}:./${p}`]), mode: mode === "100755" ? 0o777 : 0o666, checkout: true }; // ./: the path read from dir, as mustFail reads it
}
