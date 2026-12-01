// HU-5207: user config files are replaced in one step, never written in place.
// The only implementation, for kj and for the standalone ai-trash package.
// Node's standard library only: postinstall runs before anything is installed.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const orNullIfMissing = (promise) => promise.catch((error) => {
  if (error.code === "ENOENT") return null;
  throw error;
});

/** The file's text, or null when there is no file. Any other read error is thrown. */
export const readIfPresent = (file) => orNullIfMissing(fs.readFile(file, "utf8"));

/** Where the write must land, so a symlinked (even dangling) config keeps its link. */
async function resolveTarget(file) {
  const real = await orNullIfMissing(fs.realpath(file));
  if (real !== null) return real;
  const link = await orNullIfMissing(fs.readlink(file));
  return link === null ? file : resolveTarget(path.resolve(path.dirname(file), link));
}

/** A new file with the original's mode and owner (`sudo npm i -g` must not hand it to root). */
async function writeTemp(temp, text, original) {
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    if (original) {
      const created = await handle.stat();
      if (created.uid !== original.uid || created.gid !== original.gid) await handle.chown(original.uid, original.gid);
    }
    await handle.chmod(original ? original.mode & 0o777 : 0o600);
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * `previous` is the text the new one was built from, null when there was no file.
 * Limit: between the last check and the rename there is no lock the other program honours (POSIX
 * has no compare-and-rename), so the check only narrows the window to that instant.
 */
export async function writeFileAtomic(file, text, previous) {
  const target = await resolveTarget(file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeTemp(temp, text, await orNullIfMissing(fs.stat(target)));
    if ((await readIfPresent(target)) !== previous) throw new Error(`${file} changed while kj was updating it: not written`);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
