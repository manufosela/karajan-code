/**
 * HU-5201: the diff as the gates and the reviewer READ it: the BASE's git attributes and no driver,
 * so it cannot hide its own files. The verdict hash stays on the plain `git diff` CI recomputes.
 * HU-6314: nor a moved submodule commit, whatever the repo's ignore settings (SUBMODULE_DIFF_ARG).
 */
import { SUBMODULE_DIFF_ARG } from "../utils/git-diff-format.js";

const NO_DRIVERS = ["--no-ext-diff", "--no-textconv", SUBMODULE_DIFF_ARG];

/** The git arguments of a diff whose attributes come from a tree-ish. */
export const baseDiffArgs = (treeish) => [`--attr-source=${treeish}`, "diff", ...NO_DRIVERS];

/** --text prints a binary raw: its section says it is binary, as git does. */
const foldBinaries = (patch) => patch.split(/^(?=diff --git )/m).map((section) => (section.includes("\0")
  ? section.split("\n", 1)[0].replace(/^diff --git (a\/.+) (b\/.+)$/, "$&\nBinary files $1 and $2 differ\n")
  : section)).join("");

/** --numstat ignores --text: a row an attribute hid is counted from its patch; a real binary keeps its dashes. */
async function countHidden(numstat, patchOf, separator = numstat.includes("\0") ? "\0" : "\n") {
  const parts = numstat.split(separator);
  for (const [i, part] of parts.entries()) {
    if (!part.startsWith("-\t-\t")) continue;
    const path = part.slice(4); // empty in a -z rename: the old and the new path follow
    const whole = await patchOf(path || parts[i + 2]); // a rename's destination in full: it tells a real binary
    if (!whole.includes("\n@@ ") || whole.includes("\0")) continue;
    const [, ...hunks] = (path ? whole : await patchOf(parts[i + 1], parts[i + 2])).split(/^(?=@@ )/m); // a pure rename has none
    const count = (sign) => hunks.join("").split("\n").filter((l) => l.startsWith(sign)).length;
    parts[i] = `${count("+")}\t${count("-")}\t${path}`;
  }
  return parts.join(separator);
}

function oldGitReader(git, target) {
  const args = ["diff", "--text", ...NO_DRIVERS, target];
  const patchOf = (...paths) => git([...args, "-M", "--unified=0", "--", ...paths.map((path) => `:(top,literal)${path}`)]);
  return async (extra = []) => {
    const out = await git([...args, ...extra]);
    return extra.includes("--numstat") ? countHidden(out, patchOf) : foldBinaries(out);
  };
}

/** Reads the range's diff (the staged one with no range); `git(args)` gives git's stdout or throws. */
export async function baseDiffReader({ base, range = null, git, warn = (msg) => process.stderr.write(`${msg}\n`) }) {
  const target = range || "--cached";
  // With no base to resolve, the empty tree: no attribute at all applies.
  const tree = await git(["rev-parse", "--verify", "--quiet", `${base}^{tree}`]).catch(() => git(["hash-object", "-t", "tree", "/dev/null"]));
  const args = baseDiffArgs(tree.trim());
  try {
    await git([args[0], "version"]);
  } catch {
    warn("⚠ review: this git has no --attr-source (2.41 or newer has it); every file of the diff is read as text instead");
    return oldGitReader(git, target);
  }
  return (extra = []) => git([...args, target, ...extra]);
}
