// HU-5614: Composer's vendor/ in the copy of the base. Its autoloader computes the project root from its own real path, so linking vendor/ whole
// would load the working tree's classes; the copy gets real copies of autoload.php, the top-level files, composer/ and bin/, and links only to the packages,
// then Composer regenerates the autoloader in the copy from the copy's own composer.json.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

const OUTSIDE = "composer's vendor-dir points outside the project";
const leaves = (rel) => rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
const readComposer = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }; // a missing or unreadable composer.json is no PHP project: red-check reads it the same way
const entries = (dir) => fs.readdirSync(dir).filter((name) => fs.existsSync(join(dir, name))); // a dangling link is no entry: it has nothing to copy or link
const isDirectory = (path) => fs.statSync(path).isDirectory();
const tracked = (copy, name) => Boolean(fs.lstatSync(join(copy, name), { throwIfNoEntry: false })); // the copy's own entry (a tracked placeholder) is kept as it is

/**
 * Null when the copy's vendor dir is ready, or there is nothing to do; else why the red check stays unverified.
 * Nothing is created when a check refuses; a failed dump-autoload leaves its files inside the throwaway copy, whose removal deletes them.
 * @param {{ projectDir: string, wt: string, dumpAutoload?: (cwd: string, env: NodeJS.ProcessEnv) => { error?: NodeJS.ErrnoException, status: number | null, stderr?: string } }} options
 */
export function mirrorVendor({ projectDir, wt, dumpAutoload = runDumpAutoload }) {
  const composer = readComposer(join(wt, "composer.json"));
  if (!composer) return null;
  try { // the copy is the throwaway base copy, which the caller removes: a partial write never reaches the user's tree
    return mirrorInto(projectDir, wt, composer.config?.["vendor-dir"] ?? "vendor", dumpAutoload);
  } catch (error) { // an unexpected type anywhere (a file where a directory should be) is a reason, never a throw
    return `kj could not mirror Composer's vendor into the base copy: ${error.code ?? error.message}`; // Composer never runs on a partial mirror
  }
}

function mirrorInto(projectDir, wt, dir, dumpAutoload) {
  const rel = typeof dir === "string" && !isAbsolute(dir) ? relative(wt, join(wt, dir)) : "";
  if (leaves(rel)) return OUTSIDE;
  const blocked = linkedComponent(wt, rel) ?? trackedLink(join(wt, rel), posix(rel));
  if (blocked) return blocked;
  const [original, copy] = [join(projectDir, rel), join(wt, rel)];
  if (fs.existsSync(join(copy, "autoload.php")) || !fs.existsSync(original)) return null; // a committed vendor stays; none in the working tree: the run says phpunit is not installed
  const redirected = redirectedVendor(projectDir, rel); // before its real path bounds the checks below, and before anything is read through it
  if (redirected) return redirected;
  const namespaces = entries(original).filter((name) => !["composer", "bin"].includes(name) && isDirectory(join(original, name)));
  const files = entries(original).filter((name) => !namespaces.includes(name));
  const why = binLink(original, rel) ?? pathRepository(projectDir, original, namespaces, posix(rel)) ?? trackedInCopy(original, copy, namespaces, posix(rel))
    ?? dependencyMisfit({ projectDir, wt, original });
  if (why) return why;
  copyComposerFiles(original, copy, files);
  namespaces.forEach((ns) => linkPackages(join(original, ns), join(copy, ns)));
  return dumpFailure(dumpAutoload(wt, composerEnv(wt, copy))); // the autoloader regenerated from the copy's composer.json: every project path is the base's
}

const posix = (path) => path.split(sep).join("/");
const packages = (nsDir) => entries(nsDir).filter((pkg) => isDirectory(join(nsDir, pkg)));

function trackedLink(copy, prefix) { // any link the base copy tracks in its vendor dir: it would load the working tree's classes, or take a write outside the throwaway copy
  if (!fs.lstatSync(copy, { throwIfNoEntry: false })) return null;
  const link = fs.readdirSync(copy, { withFileTypes: true, recursive: true }).find((entry) => entry.isSymbolicLink()); // never descends through a link
  return link ? `the base copy tracks a link inside ${prefix} (${posix(relative(copy, join(link.parentPath, link.name)))})` : null;
}

function trackedInCopy(original, copy, namespaces, prefix) { // a namespace merges; a package the base tracks would mix its files with the installed ones
  for (const ns of namespaces) {
    const stat = fs.lstatSync(join(copy, ns), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) return `the base copy has ${prefix}/${ns} as a ${stat.isSymbolicLink() ? "link" : "file"}, not a directory`;
    const pkg = stat && packages(join(original, ns)).find((name) => tracked(join(copy, ns), name));
    if (pkg) return `${prefix}/${ns}/${pkg} is tracked in the base copy; kj cannot tell its files from the installed ones`;
  }
  return null;
}

function linkedComponent(wt, rel) { // a linked component would send what the mirror creates outside the throwaway copy; a missing one ends the walk
  const parts = rel.split(sep);
  for (let i = 1; i <= parts.length; i++) {
    const component = parts.slice(0, i).join("/");
    const stat = fs.lstatSync(join(wt, component), { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) return `composer's vendor-dir goes through a link in the base copy (${component})`;
  }
  return null;
}

function redirectedVendor(projectDir, rel) { // a link on the working tree's vendor path that lands in the project, or on a directory holding it, would let the checks below take the working tree's own files for installed packages
  const parts = rel.split(sep);
  const link = parts.map((_, i) => parts.slice(0, i + 1).join("/")).find((path) => fs.lstatSync(join(projectDir, path)).isSymbolicLink());
  if (!link) return null;
  const [root, real] = [fs.realpathSync(projectDir), fs.realpathSync(join(projectDir, rel))];
  const [inProject, holdsProject] = [relative(root, real), !leaves(relative(real, root))];
  if (inProject !== "" && leaves(inProject) && !holdsProject) return null; // wholly outside the project, like a shared cache: a package there that resolves into the project is still refused below
  const where = holdsProject ? "onto a directory that holds the project" : `into the project (${posix(inProject) || "."})`;
  return `composer's vendor-dir goes through a link in the working tree (${link}) ${where}`;
}

function binLink(original, rel) { // an old Composer bin link resolves to the working tree's package, whose autoloader is the working tree's
  const bin = join(original, "bin");
  const linked = fs.existsSync(bin) ? fs.readdirSync(bin, { withFileTypes: true }).find((e) => e.isSymbolicLink()) : undefined;
  return linked ? `${rel.split(sep).join("/")}/bin/${linked.name} is a link: through it PHPUnit would load the working tree's autoloader` : null;
}

function pathRepository(projectDir, original, namespaces, prefix) { // a package whose real path is the project's own code, or with a link inside it out of the vendor dir
  const [root, vendor] = [projectDir, original].map((dir) => fs.realpathSync(dir));
  for (const ns of namespaces) {
    for (const pkg of entries(join(original, ns))) {
      const path = join(original, ns, pkg);
      const at = intoWorkingTree(root, vendor)(fs.realpathSync(path));
      if (at) return `the Composer package ${ns}/${pkg} is a path repository in the project (${at}), its working-tree code would run`;
      const inner = isDirectory(path) ? linkOut(path, vendor) : null;
      if (inner) return `${prefix}/${ns}/${pkg} has a link out of ${prefix} (${inner})`;
    }
  }
  return null;
}

const intoWorkingTree = (root, vendor) => (real) => { // the project-relative path of a real path in the project but outside its vendor dir; else null
  const [inProject, inVendor] = [relative(root, real), relative(vendor, real)];
  const isProjectCode = inProject === "" || !leaves(inProject); // "" is the project root itself: inside, like any path repository
  return isProjectCode && leaves(inVendor) ? posix(inProject) || "." : null;
};
const resolved = (path) => { try { return fs.realpathSync(path); } catch { return null; } }; // a dangling link resolves nowhere: it loads nothing

function linkOut(pkg, vendor) { // a link inside a package out of the vendor dir (src -> the working tree's src, or a cache that could lead back) could load working-tree code
  for (const entry of fs.readdirSync(pkg, { withFileTypes: true, recursive: true })) { // never descends through a link
    const real = entry.isSymbolicLink() ? resolved(join(entry.parentPath, entry.name)) : null;
    if (real && !inPackage(relative(vendor, real))) return posix(relative(pkg, join(entry.parentPath, entry.name)));
  }
  return null;
}
const inPackage = (rel) => { // inside some vendor/<ns>/<pkg>: never autoload.php, composer/ or bin/, which would load the live autoloader
  const parts = rel.split(sep);
  return !leaves(rel) && parts.length >= 2 && !["composer", "bin"].includes(parts[0]);
};

const DUMP = ["dump-autoload", "--no-scripts", "--no-plugins", "--no-interaction", "--quiet"];
const runDumpAutoload = (cwd, env) => spawnSync("composer", DUMP, { cwd, env, encoding: "utf8" }); // no shell: the arguments are fixed
const composerEnv = (wt, vendor) => { // kj's COMPOSER, COMPOSER_VENDOR_DIR or COMPOSER_BIN_DIR could point the dump at the live working tree
  const env = { ...process.env, COMPOSER: join(wt, "composer.json"), COMPOSER_VENDOR_DIR: vendor };
  delete env.COMPOSER_BIN_DIR;
  return env;
};

function dumpFailure({ error, status, stderr }) { // null when Composer regenerated the copy's autoloader; else why it did not
  const prefix = "composer dump-autoload failed in the base copy";
  if (error?.code === "ENOENT") return `${prefix}: composer is not installed or not on the PATH`;
  if (!error && status === 0) return null;
  const line = String(stderr ?? "").split("\n").map((text) => text.trim()).find(Boolean);
  const exitCode = `exit code ${status}`;
  return `${prefix}: ${line ?? error?.message ?? exitCode}`;
}

const DEPENDENCIES_DIFFER = "the working tree's Composer dependencies differ from the base copy's";
const INSTALLED_DIFFERS = "the working tree's installed Composer packages differ from the base copy's composer.lock (run composer install)";
const lockEntry = ({ name, version, source, dist, autoload } = {}) => JSON.stringify( // where the code comes from, and how Composer autoloads it, is the package's identity
  [name, version, source?.type, source?.url, source?.reference, dist?.type, dist?.url, dist?.reference, dist?.shasum, autoload].map((part) => part ?? null));
const NO_LOCKS = "kj needs composer.lock in both the base copy and the working tree to reuse the installed Composer packages"; // equal requirements do not prove the same packages: another repository may serve the same name and constraint

function dependencyMisfit({ projectDir, wt, original }) { // the copy links the working tree's installed packages: reused only where the base would install the same ones
  const locks = [lockedSet(join(wt, "composer.lock"), "the base copy's"), lockedSet(join(projectDir, "composer.lock"), "the working tree's")];
  const unreadable = locks.find((lock) => typeof lock === "string");
  if (unreadable) return unreadable;
  if (!locks.every(Boolean)) return NO_LOCKS;
  return isDeepStrictEqual(...locks) ? installedMisfit(original, locks[0]) : `${DEPENDENCIES_DIFFER} (composer.lock)`;
}

function lockedSet(file, owner) { // null without a lock; else each installed package's identity (lockEntry), order-independent, or why it cannot be read
  if (!fs.existsSync(file)) return null;
  const lock = readComposer(file);
  const sections = [lock?.packages, lock?.["packages-dev"] ?? []]; // packages-dev is absent from a lock written without dev packages
  if (!sections.every(Array.isArray)) return `${owner} composer.lock is unreadable: kj cannot tell whether the working tree's Composer dependencies fit the base copy`;
  return sections.map((list) => list.map(lockEntry).toSorted());
}

function installedMisfit(original, baseLock) { // equal locks do not prove what vendor/ holds: a branch switch without composer install leaves other versions
  const installed = readComposer(join(original, "composer", "installed.json"));
  const list = Array.isArray(installed) ? installed : installed?.packages; // Composer 1 writes a bare array, Composer 2 { packages: [...] }
  const same = Array.isArray(list) && isDeepStrictEqual(list.map(lockEntry).toSorted(), baseLock.flat().toSorted());
  return same ? null : INSTALLED_DIFFERS;
}

function copyComposerFiles(original, copy, files) { // real files, so every path Composer computes from its own __DIR__ is the copy's; a tracked file is never overwritten
  fs.mkdirSync(copy, { recursive: true });
  for (const name of files) {
    fs.cpSync(join(original, name), join(copy, name), { recursive: true, dereference: true, force: false, errorOnExist: false });
  }
}

function linkPackages(nsOriginal, nsCopy) { // third-party code, the same in the copy and the working tree; a tracked placeholder stays
  fs.mkdirSync(nsCopy, { recursive: true });
  for (const pkg of entries(nsOriginal).filter((name) => !tracked(nsCopy, name))) fs.symlinkSync(join(nsOriginal, pkg), join(nsCopy, pkg), "dir");
}
