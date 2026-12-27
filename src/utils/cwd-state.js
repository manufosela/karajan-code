// HU-6157: a terminal whose folder was deleted makes process.cwd() throw ENOENT (uv_cwd).
// kj asks once, at start, and says it in plain words instead of a raw uv_cwd.

export const DELETED_CWD_REASON = "this terminal's folder no longer exists: cd to a folder that exists and run kj again";

/** Whether the current working directory can still be read. */
export function cwdExists(getCwd = () => process.cwd()) {
  try {
    getCwd();
    return true;
  } catch {
    return false;
  }
}

/** The current working directory, or null when it was deleted. */
export const currentDirOrNull = () => (cwdExists() ? process.cwd() : null);

/**
 * Whether an error comes from reading the deleted folder: uv_cwd in its message or its syscall.
 * Any other ENOENT (a missing file, a missing program) is the command's own and is printed as always.
 */
export function isDeletedCwdError(error) {
  return /uv_cwd/.test(String(error?.message ?? "")) || error?.syscall === "uv_cwd";
}

/** A command's own catch lets a deleted folder's error go on to the CLI's last catch, which already said why. */
export function rethrowIfDeletedCwd(error) {
  if (!cwdExists() && isDeletedCwdError(error)) throw error;
}
